import { NextResponse } from "next/server";
import { apiRoute } from "@/lib/api-route";
import { getTransactionsPage } from "@/lib/horizon";
import { sorobanOperationTypes } from "@/lib/xdr";
import { rateLimitRequest } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 20;

export const GET = apiRoute(async (req: Request) => {
  // Scrolling through history asks for many pages in quick succession.
  const limited = rateLimitRequest(req, { scope: "transactions", max: 120 });
  if (limited) return limited;

  const cursor = new URL(req.url).searchParams.get("cursor");
  if (cursor !== null && !/^\d{1,20}$/.test(cursor)) {
    return NextResponse.json({ error: "Invalid cursor" }, { status: 400 });
  }

  try {
    const page = await getTransactionsPage(PAGE_SIZE, cursor ?? undefined);
    return NextResponse.json({
      items: page.items.map((tx) => ({
        hash: tx.hash,
        status: tx.successful ? "success" : "failed",
        ledger: tx.ledger,
        operationTypes: sorobanOperationTypes(tx.envelopeXdr),
      })),
      nextCursor: page.nextCursor,
    });
  } catch {
    return NextResponse.json({ error: "Couldn't load transactions" }, { status: 502 });
  }
});
