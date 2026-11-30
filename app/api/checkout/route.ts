export const runtime = "nodejs";

type CheckoutConfirmation = {
  orderId: string;
  status: "confirmed";
};

const orders = new Map<string, CheckoutConfirmation>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function POST(request: Request) {
  let body: unknown;

  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }

  if (!isRecord(body) || typeof body.orderId !== "string" || !body.orderId.trim()) {
    return Response.json(
      { error: "orderId must be a non-empty string." },
      { status: 400 },
    );
  }

  const orderId = body.orderId.trim();
  const existingOrder = orders.get(orderId);
  if (existingOrder) {
    return Response.json(existingOrder);
  }

  const validItems =
    Array.isArray(body.items) &&
    body.items.length > 0 &&
    body.items.every(isRecord);
  if (!validItems) {
    return Response.json(
      { error: "items must be a non-empty array of objects." },
      { status: 400 },
    );
  }

  if (typeof body.total !== "number" || !Number.isFinite(body.total) || body.total < 0) {
    return Response.json(
      { error: "total must be a non-negative number." },
      { status: 400 },
    );
  }

  const confirmation: CheckoutConfirmation = { orderId, status: "confirmed" };
  orders.set(orderId, confirmation);
  return Response.json(confirmation);
}
