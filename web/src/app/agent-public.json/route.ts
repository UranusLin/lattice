/**
 * GET /agent-public.json — the agent's public ML-DSA key as committed in web/agent-public.json.
 * The dashboard falls back to it while the agent's ENS name does not resolve, and says so.
 * Only public fields are copied out.
 */
import agentPublic from "../../../agent-public.json";

export function GET() {
  const { alg, publicKey, agentAddress, publicKeyKeccak256 } = agentPublic as Record<
    string,
    string
  >;
  return Response.json(
    { alg, publicKey, agentAddress, publicKeyKeccak256 },
    { headers: { "cache-control": "public, max-age=300" } },
  );
}
