export const runtime = "edge";

const headers = { "Cache-Control": "no-store" };

export function GET() {
  return new Response("ok", { headers });
}

export function HEAD() {
  return new Response(null, { headers });
}
