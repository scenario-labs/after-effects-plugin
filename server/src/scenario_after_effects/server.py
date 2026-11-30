"""The MCP server (stdio): the tools of the catalog, their answers as results with structured content (SPEC 3.1)."""
import json

import mcp.types as types
from mcp.server.lowlevel import Server

from . import catalog, tools, tools_change, validate
from .calls import Engine
from .errors import ToolError, one_line, refused, scrub
from .mailbox import Mailbox

CLIENT_SAFE = set("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 ._-")


def client_name(text):
    """A client's name as the bridge filters it (origin, SPEC 2.1): letters, digits, space, dot, underscore, hyphen."""
    out = "".join(c for c in str(text or "") if c in CLIENT_SAFE)[:48]
    return out or "unknown"


class AfterEffectsServer:
    def __init__(self, mailbox=None, engine=None):
        self.engine = engine or Engine(mailbox or Mailbox())
        self.mcp = Server(catalog.SERVER_NAME, version=catalog.VERSION, instructions=catalog.INSTRUCTIONS,
                          on_list_tools=self._on_list_tools, on_call_tool=self._on_call_tool)
        self.mcp.middleware.clear()             # the library's tracing step (OpenTelemetry): this server traces nothing

    def list_tools(self):
        return [types.Tool(name=t["name"], title=t["title"], description=t["description"], input_schema=t["inputSchema"],
                           output_schema=t["outputSchema"], annotations=types.ToolAnnotations(**t["annotations"]))
                for t in catalog.TOOLS]

    async def call(self, name, arguments, client="unknown"):
        """One tool call. Returns (result dict, None) or (None, ToolError). Never raises for a tool's own failure."""
        try:
            if name not in catalog.BY_NAME:
                raise refused("InvalidParameter", "This server has no tool named %s." % one_line(name, 64))
            args = validate.clean(name, arguments)
            fn = tools.TOOLS.get(name) or tools_change.TOOLS.get(name)
            if fn is None:
                raise refused("Internal", tools.NOT_IMPLEMENTED)
            client = client_name(client)
            self.engine.mb.note_client(client, self.engine.now())
            return scrub(await fn(self, args, client)), None
        except ToolError as e:
            return None, e
        except Exception as e:                  # a fault of the server: its type only, never its text
            return None, refused("Internal", "The server raised an error it did not expect (%s)." % type(e).__name__)

    @staticmethod
    def _client(ctx):
        """The name the client gave: at the handshake, or with each request where the protocol has no handshake."""
        try:
            return ctx.session.client_params.client_info.name
        except Exception:
            return "unknown"

    async def _on_list_tools(self, ctx, params):
        return types.ListToolsResult(tools=self.list_tools())

    async def _on_call_tool(self, ctx, params):
        # the arguments are checked by validate.clean, against the catalog: the library checks neither side
        result, error = await self.call(params.name, params.arguments, self._client(ctx))
        if error is not None:
            return types.CallToolResult(content=[types.TextContent(type="text", text=error.text())],
                                        structured_content=error.content(), is_error=True)
        return types.CallToolResult(content=[types.TextContent(type="text", text=json.dumps(result, ensure_ascii=False))],
                                    structured_content=result, is_error=False)

    async def run_stdio(self):
        from mcp.server.stdio import stdio_server
        try:
            self.engine.mb.ensure()
            self.engine.mb.housekeeping()
        except ToolError:
            pass                                # the tools say MailboxPermissions; the server still answers
        async with stdio_server() as (read, write):
            try:
                await self.mcp.run(read, write, self.mcp.create_initialization_options())
            finally:
                await self.engine.close()
