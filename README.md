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
3. Keep the name `robixblender-mcp` and the deploy command `npx wrangler deploy`, then deploy.
4. Copy the address, like `https://robixblender-mcp.<you>.workers.dev`.

From a computer: `npx wrangler deploy` in the repository folder.

## 3. Connect Claude
1. In the app tap **AI / MCP**, paste the Worker address, tap **Connect**, then **Copy MCP URL**.
2. In Claude: **Settings → Connectors → Add custom connector**, paste the URL, no authentication.
3. In a new chat, enable the connector and ask: *"Read my scene, build a small house and animate the door."*

Good to know:
- Anyone who has the `/mcp/<id>` URL can edit your open scene. Treat it like a password.
- Nothing is saved, including this URL. Keep a copy; next time paste the whole URL into the Worker field to reuse the same Claude connector.
- Android may freeze a background app. If Claude gets a timeout, use split screen, or run Claude on another device.

Tools: `see_3d_view`, `read_scene`, `build_model`, `modify_object`, `delete_object`, `animate_object`, `control_timeline`, `get_rbxlx_code`.

## 4. Publish to Roblox
1. Creator Dashboard → **API keys** → create a key with **universe-places → Write** for your experience (to publish live, also add the publish operation if it is listed).
2. In the app tap **Publish**, fill in the key, Universe ID, Place ID and Worker address.
3. Start with **Saved** on a **test place**.

**Uploading replaces the whole place.** Scripts, terrain and anything else not in your RobixBlender scene will be gone from that new version. Only use your own Worker, because your API key passes through it.

## Limits
- Imported `.glb/.gltf/.obj` meshes export as placeholder boxes (Roblox meshes need uploaded asset IDs).
- Timeline animations play in RobixBlender only; they are not exported.
- The R15 dummy exports as anchored parts, without Motor6D joints or a Humanoid.
- Pick a `.gltf` together with its `.bin` and textures in one selection. `.obj` files import without `.mtl` materials.

## Run in a browser
Serve `www/` with any static server, for example `npx serve www`.
