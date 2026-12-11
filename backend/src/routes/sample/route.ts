import { db } from "@/db/store";
import { setSample } from "@/engine/sample";
import { respond } from "../http";

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  return respond(() => setSample(db(), !!body.on));
}
