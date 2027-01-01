// RobixBlender MCP server + Roblox Open Cloud proxy (Cloudflare Worker).
// AI client  --POST /mcp?session=<id>-->  Worker  --WebSocket /ws?session=<id>-->  RobixBlender app.
// Nothing is stored or logged: the Durable Object only relays messages.

const SUPPORTED = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const SESSION_RE = /^[A-Za-z0-9_-]{16,64}$/;
const MAX_PLACE_BYTES = 20 * 1024 * 1024;
const ALLOWED_ORIGIN = /^(https:\/\/([a-z0-9-]+\.)?(claude\.ai|claude\.com|anthropic\.com|chatgpt\.com|openai\.com)|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?)$/;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, accept, authorization, x-api-key, last-event-id, mcp-protocol-version, mcp-session-id, mcp-method, mcp-name",
  "Access-Control-Expose-Headers": "mcp-session-id, mcp-protocol-version",
  "Access-Control-Max-Age": "86400",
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
const target = { type: "string", description: "Name, path (Model/Part) or id from get_scene_hierarchy" };
const tool = (name, description, properties = {}, required = []) => ({
  name, description, inputSchema: { type: "object", properties, required },
});

const frameNo = { type: "integer", minimum: 0, maximum: 120 };
const keyProps = {
  frame: frameNo,
  position: vec("World studs. For rig limbs: offset from the rest pose."),
  rotation: vec("Degrees. For rig limbs: joint angle from the rest pose."),
  scale: vec("Multiplier"),
  color: { type: "string", description: "#rrggbb (parts only)" },
  easing: { type: "string", enum: ["linear", "easeInOut", "bounce"], description: "Easing into this keyframe" },
};
const pick = (...keys) => Object.fromEntries(keys.map((k) => [k, partProps[k]]));

const TOOLS = [
  tool("get_scene_hierarchy", "Full JSON hierarchy: ids, names, types, transforms, sizes, colours, materials and animation tracks. Call this before editing."),
  tool("get_view", "Camera, timeline state, selection and a compact scene summary."),
  tool("add_primitive", "Add one object. 1 unit = 1 stud, Y is up, the baseplate top is Y=0. R15Rig is a 15-part dummy with animatable limbs.", partProps, ["type"]),
  tool("build_model", "Add many parts at once (all or nothing); set `model` to group them.",
    {
      model: { type: "string", description: "Optional new Model that groups the parts" },
      parts: { type: "array", items: { type: "object", properties: partProps }, maxItems: 500 },
    }, ["parts"]),
  tool("transform_object", "Move, rotate, resize or scale an object. position/rotation are world values; size is for parts; scale multiplies a part or mesh's current size.",
    { target, ...pick("position", "rotation", "size"), scale: vec("Multiplier") }, ["target"]),
  tool("set_material", "Change a part's colour, Roblox material, transparency or physics flags.",
    { target, ...pick("color", "material", "transparency", "anchored", "canCollide") }, ["target"]),
  tool("rename_object", "Rename an object.", { target, name: { type: "string" } }, ["target", "name"]),
  tool("parent_object", "Move an object under a Model or part, keeping its place in the world. Omit parent for the top level. Rig limbs cannot be moved.",
    { target, parent: { type: "string", description: "New parent: name, path or id" } }, ["target"]),
  tool("duplicate_object", "Copy a single part next to itself.", { target }, ["target"]),
  tool("delete_object", "Delete an object and its children.", { target }, ["target"]),
  tool("select_object", "Select an object in the editor and point the camera at it.", { target }, ["target"]),
  tool("set_camera", "Move the editor camera.", { position: vec("Camera position"), target: vec("Point to look at") }),
  tool("set_keyframe", "Set one keyframe (30 fps, frames 0-120).", { target, ...keyProps }, ["target", "frame"]),
  tool("animate_object", "Set many keyframes on one object.",
    {
      target,
      keyframes: { type: "array", items: { type: "object", properties: keyProps, required: ["frame"] } },
      replace: { type: "boolean", description: "Drop this object's existing keyframes first" },
    }, ["target", "keyframes"]),
  tool("delete_keyframes", "Delete an object's keyframe at `frame`, or all its keyframes if frame is omitted.", { target, frame: frameNo }, ["target"]),
  tool("set_timeline", "Set timeline length, loop or current frame.",
    { length: { type: "integer", minimum: 1, maximum: 120 }, loop: { type: "boolean" }, frame: frameNo }),
  tool("play_animation", "Play the timeline, optionally from a frame.", { from: frameNo, loop: { type: "boolean" } }),
  tool("pause_animation", "Pause the timeline."),
  tool("stop_animation", "Stop the timeline and return to frame 0."),
  tool("create_mesh", "Create an editable polygon mesh from a primitive, or from your own vertices and faces (local studs, counter-clockwise seen from outside).",
    {
      ...pick("name", "parent", "position", "rotation", "color", "material"),
      primitive: { type: "string", enum: ["cube", "plane", "wedge", "cylinder", "sphere"] },
      size: vec("Size of the primitive in studs"),
      vertices: { type: "array", items: vec("x, y, z"), maxItems: 5000 },
      faces: { type: "array", items: { type: "array", items: { type: "integer", minimum: 0 }, minItems: 3 }, maxItems: 5000 },
    }),
  tool("convert_to_mesh", "Turn a Block, Wedge, Cylinder or Sphere part into an editable mesh.", { target }, ["target"]),
  tool("get_mesh", "Vertices and faces (with index, centre and normal) of an editable mesh. Call before edit_mesh.", { target }, ["target"]),
  tool("edit_mesh", "Edit an editable mesh. extrude/inset/delete_faces need faces; merge_vertices needs vertices; transform_vertices takes vertices or faces; subdivide without faces splits everything.",
    {
      target,
      operation: { type: "string", enum: ["extrude", "inset", "subdivide", "delete_faces", "merge_vertices", "transform_vertices"] },
      faces: { type: "array", items: { type: "integer", minimum: 0 } },
      vertices: { type: "array", items: { type: "integer", minimum: 0 } },
      distance: { type: "number", description: "extrude distance in studs (default 1)" },
      amount: { type: "number", description: "inset fraction between 0 and 1 (default 0.25)" },
      translate: vec("studs, local"), rotate: vec("degrees about the selection centre"), scale: vec("multiplier about the selection centre"),
    }, ["target", "operation"]),
  tool("export_obj", "Wavefront OBJ text of the scene's parts and meshes, or of one object.", { target }),
  tool("get_rbxlx_code", "The .rbxlx XML of the scene (rest pose; animations and mesh geometry are not included)."),
];

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });

    const [, route, a, b] = url.pathname.split("/");

    if (route === "mcp" || route === "ws") {
      const session = url.searchParams.get("session") || "";
      if (!SESSION_RE.test(session)) return json({ error: "session must be 16-64 letters, numbers, - or _" }, 400);
      if (route === "mcp") {
        // Browser pages other than known AI clients are refused (DNS rebinding protection).
        const origin = request.headers.get("Origin");
        if (origin && !ALLOWED_ORIGIN.test(origin)) return json({ error: "Origin not allowed" }, 403);
      }
      return env.MCP_RELAY.get(env.MCP_RELAY.idFromName(session)).fetch(request);
    }

    if (route === "publish" && request.method === "POST") return publish(request, url, a, b);

    if (!route) return json({ name: "robixblender-mcp", ok: true, mcp: "/mcp?session=<id>" });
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

export class McpRelay {
  constructor(state) {
    this.state = state;
    this.pending = new Map();
    this.seq = 0;
  }

  app() {
    return this.state.getWebSockets().find((ws) => ws.readyState === 1); // 1 = open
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
        // Tell the app which AI is here, so it can show it in the 3D view.
        this.client = String(msg.params?.clientInfo?.name || "").slice(0, 60);
        try { this.app()?.send(JSON.stringify({ type: "hello", client: this.client })); } catch { /* app gone */ }
        return ok({
          protocolVersion: SUPPORTED.includes(asked) ? asked : SUPPORTED[0],
          capabilities: { tools: {} },
          serverInfo: { name: "robixblender", version: "2.0.0" },
          instructions: "Controls a live RobixBlender 3D scene on the user's phone. Call get_scene_hierarchy before editing.",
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
    if (!socket) throw new Error("RobixBlender is not connected. Open the app, tap Connect AI (MCP) and connect with this same session ID.");
    const id = `${Date.now()}-${++this.seq}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("The app did not answer in 30s. Bring RobixBlender to the foreground and retry."));
      }, 30000);
      this.pending.set(id, { resolve, reject, timer });
      try {
        socket.send(JSON.stringify({ type: "call", id, name, args, client: this.client }));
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
