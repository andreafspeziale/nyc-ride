# Working on NYC Ride

NYC Ride adds tracking and directions to Bike Around NYC. Start with the [README](README.md) for installation and controls. Manual riding and address lookup must work without WebMCP or Browse.

## Making changes

- Check `git status` first. Preserve existing work, including untracked files. Ask if it overlaps your task. Branch from `develop` using `<type>/<description>`, follow [Conventional Commits](.commitlintrc.json), and leave `main` for stable checkpoints.
- Identify the intended outcome, what must stay unchanged, and how to verify both. Prefer the smallest complete change. Ask before expanding scope, adding permissions, or publishing anything.
- Keep one source of truth. Enforce rules with tests or configuration where possible. Update stale instructions in place. Add guidance only to prevent a specific mistake: user instructions in the README, non-obvious project decisions here. Keep experiment plans and run logs out of both.

## Boundaries to preserve

- [Game integration](src/riding/game.ts) adapts a private runtime. Wait for the live minimap, not the loading screen. Keep controls anchored as they expand, the speed display and subtitles visible, and the map clickable. Respect reduced motion.
- [Navigation](src/navigation/) owns the route and guidance for both the HUD and the agent. Use the game’s rideable roads and the bundled index. Keep [street normalization](src/navigation/street-names.ts) shared with the [index builder](scripts/build-addresses.ts).
- [Agent riding](src/riding/agent-riding.ts) exposes bounded inputs, not an autopilot. Require the rider’s opt-in on every page load. Never enable it for them. Allow one movement at a time. Manual takeover must revoke the tools. Any interruption must release held keys. Releasing keys is not braking.
- Keep the game page, [isolated bridge](src/badge-bridge.ts), [service worker](src/background.ts), and options page separate. Validate messages at each boundary. Restrict game requests to the top frame on the [declared sites](extension/manifest.json). Never expose saved coverage to the page or log prompts and address queries.
- [Exploration](src/exploration/) counts overlapping spans once. Interrupt sampling across jumps and pauses. Preserve the single writer, per-origin and per-map isolation, and non-destructive merging of older saves and concurrent tabs.

## Releases

- Squash feature PRs into `develop` with a Conventional Commit title. Use a **merge commit** for `develop` → `main` so [release-it](.release-it.json) sees each change.
- Set the same stable version in [package.json](package.json) and the [manifest](extension/manifest.json) before merging to `main`. The [version check](test/release.test.ts) uses all changes since the previous stable tag. Notes-only changes keep the version unchanged.
- The [workflow](.github/workflows/test.yml) tags the tested commit and publishes its ZIP. Never move a published tag or rebuild the asset for upload.

## Verification

- Use the [pinned Bun version](package.json) and write code, scripts, and tests in TypeScript. Use `bun:test` for tests. Files in `extension/*.js` are build output; do not edit them. Run `bun run check` and `bun test`. Keep domain tests beside the code and cross-context and packaging tests in [test/](test/).
- For local development, run `bun run build --unpacked` and reload the extension and game tabs. For packaging, run `bun run build` and test the resulting ZIP, not the unpacked copy.
- Point `CHROME_BIN` at the Chrome for Testing or Chromium executable and run `bun run smoke <zip>`. Set `TEST_WEBMCP=1` for agent changes. The [smoke test](test/smoke-chrome.ts) uses a local fixture. It cannot verify live game compatibility, bike handling, or agent latency.
- For index changes, run `bun test test/build-addresses.test.ts`. Don’t refresh the snapshot for routine tests.
- Review the full diff, including new files, before handing off. Remove unrelated additions you made. Report what passed, what was simulated, and what still needs a real ride.
- Before public distribution, confirm the code license and the snapshot’s redistribution terms, and test the final ZIP in a clean Chrome profile.
