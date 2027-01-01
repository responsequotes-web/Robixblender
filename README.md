# RobixBlender

Mobile-first 3D and Roblox studio: a static web app in `www/`, wrapped as an Android APK with Capacitor.

## 1. Get the APK
1. Every push to `main` runs **Actions → Build RobixBlender APK** (you can also press *Run workflow*).
2. When it turns green, open **Releases** and download `RobixBlender.apk` (or take the `RobixBlender-debug` artifact from the run, which is a zip).
3. Open the file on your phone and allow installs from your browser.

Each build is signed with a new debug key, so **uninstall the old version before installing a newer one**.
The app needs internet: Three.js loads from a CDN.

## 2. Deploy the Cloudflare Worker (MCP server + publish proxy)
From a phone or any browser:
1. Sign up at dash.cloudflare.com (free).
2. **Workers & Pages → Create → Import a repository** and pick this repository.
3. Keep the name `robixblender-mcp`, set the **root directory** to `mcp-server`, and deploy with `npx wrangler deploy`.
4. Copy the address, like `https://robixblender-mcp.<you>.workers.dev`.

From a computer: `cd mcp-server && npx wrangler deploy`.

If you deployed the older version of this Worker, delete it in Cloudflare first (or change its root directory only after deleting), because the Durable Object class was renamed.

## 3. Connect an AI
1. In the app tap **Connect AI (MCP)**, paste the Worker address, tap **Connect**, then **Copy MCP link** (`https://<worker>/mcp?session=<id>`).
2. Add that link as a custom connector / MCP server with no authentication. In Claude: **Settings → Connectors → Add custom connector**. ChatGPT needs developer mode for custom MCP apps.
3. Ask: *"Read my scene, build a small house and animate the door."*

Good to know:
- Anyone who has the link can edit your open scene. Treat it like a password.
- The Worker URL and Session ID are remembered on the device; the scene is not saved.
- Android may freeze a background app. If the AI gets a timeout, use split screen, or run the AI on another device.

Tools: `get_scene_hierarchy`, `get_view`, `add_primitive`, `build_model`, `transform_object`, `set_material`, `rename_object`, `parent_object`, `duplicate_object`, `delete_object`, `select_object`, `set_camera`, `set_keyframe`, `animate_object`, `delete_keyframes`, `set_timeline`, `play_animation`, `pause_animation`, `stop_animation`, `create_mesh`, `convert_to_mesh`, `get_mesh`, `edit_mesh`, `export_obj`, `get_rbxlx_code`.

**Mesh Engine 2.0:** select a part and tap **Edit** to move, rotate or scale vertices and faces, extrude, inset, subdivide, merge, delete and undo. **File → Export OBJ** saves the real geometry (upload it in Roblox Studio to get a MeshPart).

## 4. Publish to Roblox
1. Creator Dashboard → **API keys** → create a key with **universe-places → Write** for your experience (to publish live, also add the publish operation if it is listed).
2. In the app tap **Export**, fill in the key, Universe ID, Place ID and Worker address.
3. Start with **Saved** on a **test place**.

**Uploading replaces the whole place.** Scripts, terrain and anything else not in your RobixBlender scene will be gone from that new version. Only use your own Worker, because your API key passes through it.

## Limits
- Edited meshes export to `.rbxlx` as placeholder boxes too; use OBJ for their shape.
- Imported `.glb/.gltf/.obj` meshes export as placeholder boxes (Roblox meshes need uploaded asset IDs).
- Timeline animations play in RobixBlender only; they are not exported.
- The R15 dummy exports as anchored parts, without Motor6D joints or a Humanoid.
- Pick a `.gltf` together with its `.bin` and textures in one selection. `.obj` files import without `.mtl` materials.

## Run in a browser
Serve `www/` with any static server, for example `npx serve www`.
