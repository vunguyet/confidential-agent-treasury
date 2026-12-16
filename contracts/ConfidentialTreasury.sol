// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

import {FHE, ebool, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";

/// @title ConfidentialTreasury — encrypted spending budget for an AI agent
/// @author Confidential Agent Treasury (BNB Privacy Hackathon, Zama track)
/// @notice A treasury whose balance, per-agent budget, payment amounts and
///         recipient balances are FHE-encrypted end to end. The owner funds the
///         treasury and sets an encrypted budget for one agent. The agent pays
///         recipients with encrypted amounts; the contract enforces
///         `amount <= remainingBudget` and `amount <= balance` homomorphically
///         (FHE.le + FHE.and + FHE.select), so an overspend pays exactly 0
///         without revealing the budget, the balance, or the attempted amount.
///         Recipients can decrypt only their own received total. The owner may
///         grant an auditor selective decryption of treasury totals.
///
/// @dev Confidentiality design:
///      - Every amount is an `euint64` handle. Plaintext amounts never appear
///        in calldata (inputs are external encrypted values + ZK input proof),
///        storage, or events (events carry handles and addresses only).
///      - There is no branching on encrypted values: the cap check is a
///        homomorphic select, so the transaction succeeds identically whether
///        the payment went through or was clamped to 0. Observers cannot tell
///        a clamped overspend from a real payment by success/revert or logs.
///      - ACL: every new handle is re-granted (`allowThis` + role grants)
///        because each FHE operation produces a fresh handle.
///      - Known FHEVM limitation: ACL grants on a handle cannot be revoked.
///        Clearing the auditor stops grants on *future* handles only; handles
///        already granted stay decryptable by that auditor. Grant late, and
///        rotate by transacting (new handles) after clearing.
///      - Amounts are unit-less ledger credits (6-decimal stablecoin-style
///        units by convention in the UI). See README for the internal-ledger
///        vs cUSDCMock-wrapper decision and the mainnet-readiness path.
contract ConfidentialTreasury is ZamaBscConfig {
    // ------------------------------------------------------------------ roles
    /// @notice Treasury owner: funds, sets budgets, manages roles. Can decrypt totals.
    address public owner;
    /// @notice The AI agent allowed to spend. Can decrypt remaining budget / total spent.
    address public agent;
    /// @notice Optional auditor with selective decryption of treasury totals (0 = none).
    address public auditor;
    /// @notice Plaintext kill switch for payments (amounts stay encrypted).
    bool public paused;

    // ------------------------------------------------------- encrypted state
    euint64 private _balance;
    euint64 private _remainingBudget;
    euint64 private _totalSpent;
    mapping(address => euint64) private _recipientBalance;
    mapping(address => bool) private _seenRecipient;

    // -------------------------------------------------------- plaintext meta
    /// @notice Number of payment attempts (including clamped overspends).
    uint256 public paymentCount;
    /// @notice Number of distinct recipients ever paid (attempted).
    uint256 public recipientCount;

    // ----------------------------------------------------------------- events
    /// @notice Emitted on funding. Handle only — the amount stays encrypted.
    event Funded(bytes32 balanceHandle);
    /// @notice Emitted when the agent budget is set or topped up.
    event BudgetUpdated(address indexed agent, bytes32 budgetHandle, bool topUp);
    /// @notice Emitted on every payment attempt, paid or clamped to 0.
    /// @param recipient Payment recipient (address is public by design).
    /// @param paidHandle Handle of the amount actually paid (0 if clamped).
    /// @param memoHash Hash of an offchain memo (e.g. invoice id); never plaintext.
    event PaymentAttempted(address indexed recipient, bytes32 paidHandle, bytes32 memoHash);
    event AgentUpdated(address indexed agent);
    event AuditorUpdated(address indexed auditor);
    event PausedUpdated(bool paused);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);

    // ----------------------------------------------------------------- errors
    error NotOwner();
    error NotAgent();
    error ZeroAddress();
    error TreasuryPaused();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    /// @param agent_ Initial agent allowed to spend from the treasury.
    constructor(address agent_) {
        if (agent_ == address(0)) revert ZeroAddress();
        owner = msg.sender;
        agent = agent_;
        _balance = FHE.asEuint64(0);
        _remainingBudget = FHE.asEuint64(0);
        _totalSpent = FHE.asEuint64(0);
        _grantTreasuryHandles();
    }

    // ------------------------------------------------------------- owner ops
    /// @notice Fund the treasury with an encrypted amount.
    /// @param amount External encrypted amount (client-side encrypted).
    /// @param inputProof ZK proof binding the ciphertext to this contract/caller.
    function fund(externalEuint64 amount, bytes calldata inputProof) external onlyOwner {
        euint64 amt = FHE.fromExternal(amount, inputProof);
        _balance = FHE.add(_balance, amt);
        _grantTreasuryHandles();
        emit Funded(euint64.unwrap(_balance));
    }

    /// @notice Reset the agent's remaining budget to an encrypted amount.
    function setBudget(externalEuint64 amount, bytes calldata inputProof) external onlyOwner {
        _remainingBudget = FHE.fromExternal(amount, inputProof);
        _grantTreasuryHandles();
        emit BudgetUpdated(agent, euint64.unwrap(_remainingBudget), false);
    }

    /// @notice Add an encrypted amount to the agent's remaining budget.
    function topUpBudget(externalEuint64 amount, bytes calldata inputProof) external onlyOwner {
        euint64 amt = FHE.fromExternal(amount, inputProof);
        _remainingBudget = FHE.add(_remainingBudget, amt);
        _grantTreasuryHandles();
        emit BudgetUpdated(agent, euint64.unwrap(_remainingBudget), true);
    }

    /// @notice Replace the spending agent. The new agent gets decryption rights
    ///         on current budget/spent handles; the old agent keeps rights on
    ///         handles already granted to it (ACL cannot be revoked).
    function setAgent(address agent_) external onlyOwner {
        if (agent_ == address(0)) revert ZeroAddress();
        agent = agent_;
        _grantTreasuryHandles();
        emit AgentUpdated(agent_);
    }

    /// @notice Grant an auditor selective decryption of treasury totals
    ///         (balance, remaining budget, total spent — never recipient
    ///         balances). Pass address(0) to stop grants on future handles;
    ///         already-granted handles remain decryptable (FHEVM ACL limit).
    function setAuditor(address auditor_) external onlyOwner {
        auditor = auditor_;
        if (auditor_ != address(0)) {
            FHE.allow(_balance, auditor_);
            FHE.allow(_remainingBudget, auditor_);
            FHE.allow(_totalSpent, auditor_);
        }
        emit AuditorUpdated(auditor_);
    }

    /// @notice Pause/unpause agent payments. Funding and budget ops still work.
    function setPaused(bool paused_) external onlyOwner {
        paused = paused_;
        emit PausedUpdated(paused_);
    }

    /// @notice Transfer ownership. New owner gets decryption on current handles.
    function transferOwnership(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert ZeroAddress();
        emit OwnershipTransferred(owner, newOwner);
        owner = newOwner;
        _grantTreasuryHandles();
    }

    // ------------------------------------------------------------- agent ops
    /// @notice Pay `recipient` an encrypted amount from the agent budget.
    /// @dev If the amount exceeds the encrypted remaining budget OR the
    ///      encrypted treasury balance, the paid amount is homomorphically
    ///      clamped to 0. The call never reverts for overspend and the event
    ///      is identical either way, so neither the budget nor the outcome
    ///      leaks to observers. The recipient (and only the recipient) can
    ///      decrypt their cumulative received total afterwards — which is how
    ///      a clamped payment is detected by the parties involved.
    /// @param recipient Address credited in the encrypted ledger.
    /// @param amount External encrypted amount.
    /// @param inputProof ZK input proof for `amount`.
    /// @param memoHash Hash of an offchain memo; use bytes32(0) for none.
    function pay(
        address recipient,
        externalEuint64 amount,
        bytes calldata inputProof,
        bytes32 memoHash
    ) external {
        if (msg.sender != agent) revert NotAgent();
        if (paused) revert TreasuryPaused();
        if (recipient == address(0)) revert ZeroAddress();

        euint64 amt = FHE.fromExternal(amount, inputProof);
        ebool withinBudget = FHE.le(amt, _remainingBudget);
        ebool withinBalance = FHE.le(amt, _balance);
        euint64 paid = FHE.select(FHE.and(withinBudget, withinBalance), amt, FHE.asEuint64(0));

        _remainingBudget = FHE.sub(_remainingBudget, paid);
        _balance = FHE.sub(_balance, paid);
        _totalSpent = FHE.add(_totalSpent, paid);
        _recipientBalance[recipient] = FHE.add(_recipientBalance[recipient], paid);

        if (!_seenRecipient[recipient]) {
            _seenRecipient[recipient] = true;
            recipientCount += 1;
        }
        paymentCount += 1;

        _grantTreasuryHandles();
        FHE.allowThis(_recipientBalance[recipient]);
        FHE.allow(_recipientBalance[recipient], recipient);
        emit PaymentAttempted(recipient, euint64.unwrap(paid), memoHash);
    }

    // ----------------------------------------------------------------- views
    /// @notice Handle of the encrypted treasury balance (decryptable by owner/auditor).
    function balance() external view returns (euint64) {
        return _balance;
    }

    /// @notice Handle of the encrypted remaining agent budget (owner/agent/auditor).
    function remainingBudget() external view returns (euint64) {
        return _remainingBudget;
    }

    /// @notice Handle of the encrypted cumulative amount spent (owner/agent/auditor).
    function totalSpent() external view returns (euint64) {
        return _totalSpent;
    }

    /// @notice Handle of a recipient's encrypted cumulative received total
    ///         (decryptable only by that recipient).
    function recipientBalance(address who) external view returns (euint64) {
        return _recipientBalance[who];
    }

    // -------------------------------------------------------------- internal
    /// @dev Re-grant ACL on the three treasury handles after every mutation,
    ///      because each FHE operation returns a brand-new handle.
    function _grantTreasuryHandles() internal {
        FHE.allowThis(_balance);
        FHE.allowThis(_remainingBudget);
        FHE.allowThis(_totalSpent);
        FHE.allow(_balance, owner);
        FHE.allow(_remainingBudget, owner);
        FHE.allow(_totalSpent, owner);
        // The agent may see its own remaining budget and spend total — but
        // never the treasury balance behind it.
        FHE.allow(_remainingBudget, agent);
        FHE.allow(_totalSpent, agent);
        if (auditor != address(0)) {
            FHE.allow(_balance, auditor);
            FHE.allow(_remainingBudget, auditor);
            FHE.allow(_totalSpent, auditor);
        }
    }
}
