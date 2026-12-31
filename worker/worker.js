// RobixBlender MCP server + Roblox Open Cloud proxy (Cloudflare Worker).
// Claude  --POST /mcp/<session>-->  Worker  --WebSocket-->  RobixBlender app.
// Nothing is stored or logged: the Durable Object only relays messages.

const SUPPORTED = ["2025-11-25", "2025-06-18", "2025-03-26"];
const SESSION_RE = /^[A-Za-z0-9_-]{16,64}$/;
const MAX_PLACE_BYTES = 20 * 1024 * 1024;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, accept, x-api-key, mcp-protocol-version, mcp-session-id, mcp-method, mcp-name",
};

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...CORS } });

const vec = (d) => ({ type: "array", items: { type: "number" }, minItems: 3, maxItems: 3, description: d });
const partProps = {
  name: { type: "string" },
  type: { type: "string", enum: ["Block", "Wedge", "Cylinder", "Sphere", "Spawn", "Model", "R15Rig"] },
  parent: { type: "string", description: "Name, path (Model/Part) or id of an existing Model or part" },
  position: vec("World position of the centre in studs. For R15Rig: the point on the ground between the feet."),
  rotation: vec("Orientation in degrees, Roblox YXZ order"),
  size: vec("Size in studs. Cylinder axis is X, as in Roblox."),
  color: { type: "string", description: "#rrggbb" },
  material: { type: "string", description: "Roblox material, e.g. Plastic, SmoothPlastic, Neon, Wood, Metal, Glass, Grass, Brick, Concrete" },
  transparency: { type: "number", minimum: 0, maximum: 1 },
  anchored: { type: "boolean" },
  canCollide: { type: "boolean" },
};
const target = { type: "string", description: "Name, path (Model/Part) or id from read_scene" };
const tool = (name, description, properties = {}, required = []) => ({
  name, description, inputSchema: { type: "object", properties, required },
});

const TOOLS = [
  tool("see_3d_view", "Camera position/target, current timeline frame and a compact Workspace summary."),
  tool("read_scene", "Full JSON hierarchy: ids, names, types, transforms, sizes, colours, materials, triangle counts and animation tracks."),
  tool("build_model",
    "Create parts. Give `parts` (array); set `model` to group them in a new Model. 1 unit = 1 stud, Y is up, the baseplate top is Y=0. R15Rig builds a 15-part dummy whose limbs can be animated.",
    {
      model: { type: "string", description: "Optional new Model that groups the parts" },
      parts: { type: "array", items: { type: "object", properties: partProps }, maxItems: 500 },
    }, ["parts"]),
  tool("modify_object", "Change an object's name, transform, colour, material and flags.",
    { target, ...Object.fromEntries(Object.entries(partProps).filter(([k]) => k !== "type" && k !== "parent")) }, ["target"]),
  tool("delete_object", "Delete an object and its children.", { target }, ["target"]),
  tool("animate_object",
    "Add keyframes (frames 0-120 at 30 fps). position is world studs at rest and rotation is degrees. For R15Rig limbs (e.g. Dummy/RightUpperArm) rotation is the joint angle relative to the rest pose and position is an offset. scale is a multiplier.",
    {
      target,
      keyframes: {
        type: "array",
        items: {
          type: "object",
          properties: {
            frame: { type: "integer", minimum: 0, maximum: 120 },
            position: vec("studs"), rotation: vec("degrees"), scale: vec("multiplier"),
            color: { type: "string" },
            easing: { type: "string", enum: ["linear", "easeInOut", "bounce"], description: "Easing into this keyframe" },
          },
          required: ["frame"],
        },
      },
      replace: { type: "boolean", description: "Drop this object's existing keyframes first" },
    }, ["target", "keyframes"]),
  tool("control_timeline", "Set length, play, pause, loop or scrub the timeline.",
    {
      length: { type: "integer", minimum: 1, maximum: 120 },
      action: { type: "string", enum: ["play", "pause", "stop"] },
      loop: { type: "boolean" },
      frame: { type: "integer", minimum: 0, maximum: 120 },
    }),
  tool("get_rbxlx_code", "The .rbxlx XML of the current scene (rest pose; animations and imported mesh geometry are not included)."),
];

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });

    const [, route, a, b] = url.pathname.split("/");

    if ((route === "mcp" || route === "ws") && a) {
      if (!SESSION_RE.test(a)) return json({ error: "Invalid session id" }, 400);
      if (route === "mcp") {
        // Reject browser pages other than Claude (DNS rebinding protection).
        const origin = request.headers.get("Origin");
        if (origin && !/^https:\/\/([a-z0-9-]+\.)?(claude\.ai|claude\.com|anthropic\.com)$/.test(origin)) {
          return json({ error: "Origin not allowed" }, 403);
        }
      }
      return env.SESSIONS.get(env.SESSIONS.idFromName(a)).fetch(request);
    }

    if (route === "publish" && request.method === "POST") return publish(request, url, a, b);

    if (!route) return json({ name: "robixblender-mcp", ok: true, mcp: "/mcp/<session-id>" });
    return json({ error: "Not found" }, 404);
  },
};

async function publish(request, url, universeId, placeId) {
  const key = request.headers.get("x-api-key");
  const versionType = url.searchParams.get("versionType") || "Saved";
  if (!/^\d+$/.test(universeId || "") || !/^\d+$/.test(placeId || "")) return json({ error: "Universe ID and Place ID must be numbers" }, 400);
  if (!["Published", "Saved"].includes(versionType)) return json({ error: "Bad versionType" }, 400);
  if (!key) return json({ error: "Missing x-api-key" }, 401);

  const body = await request.arrayBuffer();
  if (!body.byteLength || body.byteLength > MAX_PLACE_BYTES) return json({ error: "Place file is empty or too large" }, 413);

  const upstream = await fetch(
    `https://apis.roblox.com/universes/v1/${universeId}/places/${placeId}/versions?versionType=${versionType}`,
    { method: "POST", headers: { "x-api-key": key, "content-type": "application/xml" }, body },
  );
  return new Response(await upstream.text(), {
    status: upstream.status,
    headers: { "content-type": upstream.headers.get("content-type") || "text/plain", ...CORS },
  });
}

export class Session {
  constructor(state) {
    this.state = state;
    this.pending = new Map();
    this.seq = 0;
  }

  app() {
    return this.state.getWebSockets().at(-1);
  }

  async fetch(request) {
    const route = new URL(request.url).pathname.split("/")[1];

    if (route === "ws") {
      if (request.headers.get("Upgrade") !== "websocket") return json({ error: "Expected WebSocket" }, 426);
      for (const old of this.state.getWebSockets()) old.close(4000, "Replaced by a newer connection");
      const pair = new WebSocketPair();
      this.state.acceptWebSocket(pair[1]);
      return new Response(null, { status: 101, webSocket: pair[0] });
    }

    if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST", ...CORS } });

    // This is an initialize-based server. Newer stateless clients get an empty
    // 400 here and fall back to initialize, as the MCP spec describes.
    const version = request.headers.get("mcp-protocol-version");
    if (version && !SUPPORTED.includes(version)) return new Response(null, { status: 400, headers: CORS });

    let msg;
    try { msg = await request.json(); } catch { return json(rpcError(null, -32700, "Parse error"), 400); }
    if (!msg || Array.isArray(msg) || typeof msg.method !== "string") return json(rpcError(null, -32600, "Invalid request"), 400);
    if (msg.id === undefined) return new Response(null, { status: 202, headers: CORS });

    const ok = (result) => json({ jsonrpc: "2.0", id: msg.id, result });
    switch (msg.method) {
      case "initialize": {
        const asked = msg.params?.protocolVersion;
        return ok({
          protocolVersion: SUPPORTED.includes(asked) ? asked : SUPPORTED[0],
          capabilities: { tools: {} },
          serverInfo: { name: "robixblender", version: "1.0.0" },
          instructions: "Controls a live RobixBlender 3D scene on the user's phone. Call read_scene before editing.",
        });
      }
      case "ping": return ok({});
      case "tools/list": return ok({ tools: TOOLS });
      case "tools/call": {
        const name = msg.params?.name;
        if (!TOOLS.some((t) => t.name === name)) return json(rpcError(msg.id, -32602, "Unknown tool"));
        try {
          const data = await this.callApp(name, msg.params.arguments || {});
          return ok({ content: [{ type: "text", text: typeof data === "string" ? data : JSON.stringify(data) }] });
        } catch (e) {
          return ok({ isError: true, content: [{ type: "text", text: e.message }] });
        }
      }
      default: return json(rpcError(msg.id, -32601, "Method not found"));
    }
  }

  callApp(name, args) {
    const socket = this.app();
    if (!socket) throw new Error("RobixBlender is not connected. Open the app, tap AI / MCP and Connect with this same session URL.");
    const id = `${Date.now()}-${++this.seq}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("The app did not answer in 30s. Bring RobixBlender to the foreground and retry."));
      }, 30000);
      this.pending.set(id, { resolve, reject, timer });
      try {
        socket.send(JSON.stringify({ type: "call", id, name, args }));
      } catch {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new Error("Lost the connection to the app."));
      }
    });
  }

  webSocketMessage(ws, raw) {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (msg.type === "ping") return ws.send('{"type":"pong"}');
    const p = this.pending.get(msg.id);
    if (!p || msg.type !== "result") return;
    clearTimeout(p.timer);
    this.pending.delete(msg.id);
    if (msg.ok) p.resolve(msg.data);
    else p.reject(new Error(msg.error || "Tool failed"));
  }

  webSocketClose(ws, code) {
    try { ws.close(code === 1005 || code === 1006 ? 1000 : code); } catch { /* already closed */ }
  }
}

function rpcError(id, code, message) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}
