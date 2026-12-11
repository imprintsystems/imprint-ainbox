import { handleMcp } from "@/mcp/server";

// The owner's agents use /mcp with an access key (server.ts); this path is for the signed-in web app.
export const POST = (req: Request) => handleMcp(req);
export const GET = () => Response.json({ error: "This MCP endpoint is stateless: POST only" }, { status: 405, headers: { Allow: "POST" } });
