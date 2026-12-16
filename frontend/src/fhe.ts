// Zama FHE client helpers. All encryption happens in the browser; input
// proofs and user decryption go through the keyless Zama testnet relayer
// directly from the user's browser (no backend, no API key).
import { createPublicClient, http } from "viem";
import { bscTestnet, sepolia } from "viem/chains";
import { createFhevmClient, initFhevmRuntime, setFhevmRuntimeConfig } from "@fhevm/sdk/viem";
import { bscTestnet as fheBscTestnet, sepolia as fheSepolia } from "@fhevm/sdk/chains";
import { TREASURY_ADDRESS } from "./config";

let clientPromise: Promise<any> | null = null;

export function getFheClient(): Promise<any> {
  if (!clientPromise) {
    clientPromise = (async () => {
      setFhevmRuntimeConfig({});
      await initFhevmRuntime();
      const publicClient = createPublicClient({
        chain: bscTestnet,
        transport: http("https://data-seed-prebsc-1-s1.bnbchain.org:8545"),
      });
      const sepoliaClient = createPublicClient({ chain: sepolia, transport: http() });
      return createFhevmClient({
        publicClient: publicClient as any,
        chain: fheBscTestnet,
        options: { keyVerification: { chain: fheSepolia, client: sepoliaClient as any } },
      });
    })();
  }
  return clientPromise;
}

/** Encrypt a uint64 amount for this treasury, bound to the caller's address. */
export async function encryptAmount(value: bigint, userAddress: string) {
  const client = await getFheClient();
  const r = await client.encryptValue({
    value: { type: "uint64", value },
    contractAddress: TREASURY_ADDRESS,
    userAddress,
  });
  return { encryptedValue: r.encryptedValue as `0x${string}`, inputProof: r.inputProof as `0x${string}` };
}

/**
 * User-decrypt one handle. The wallet signs an EIP-712 decryption permit;
 * the relayer only returns the plaintext if the ACL grants this address.
 */
export async function decryptHandle(handle: string, walletClient: any, account: string): Promise<bigint> {
  const client = await getFheClient();
  const transportKeyPair = await client.generateTransportKeyPair();
  const signedPermit = await client.signDecryptionPermit({
    contractAddresses: [TREASURY_ADDRESS],
    startTimestamp: Math.floor(Date.now() / 1000),
    durationSeconds: 86400,
    signerAddress: account,
    signer: walletClient,
    transportKeyPair,
  });
  const result = await client.decryptValue({
    encryptedValue: handle,
    contractAddress: TREASURY_ADDRESS,
    transportKeyPair,
    signedPermit,
  });
  return BigInt(result.value);
}
