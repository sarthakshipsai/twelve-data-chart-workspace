# Run the workspace

From this directory, start the development server with `npm start`. It listens on loopback port 4182. The [project README](../README.md#run-locally) covers the Node.js version, market-data key and optional analyst sign-in.

## Run the local production release

```sh
npm run build:release
npm run start:release
```

The launcher serves the application at [localhost:4193](http://127.0.0.1:4193/). The build copies an explicit list of runtime modules and assets. It reads the API key from the source directory’s ignored `.env` and keeps generated account state outside the build.

## Browser workspaces

For a shared installation, run `server.mjs` with `HOSTED_WORKSPACES=1`, `PUBLIC_MODE=0`, and `HOSTED_ORIGIN` set to the exact external HTTPS origin. Forward requests to the loopback service through an HTTPS reverse proxy that overwrites the client-IP header, supports event streams without buffering, and preserves the request origin. Secure cookies assign separate chart sessions and report stores. Set up the analyst CLI under a dedicated service account for free-form replies. [Agent HTTP API](AGENT-API.md) · [Local MCP bridge](MCP.md)

## Try the engine on its own

Open the [embed example](http://127.0.0.1:4182/examples/embed.html) with the development server running. Two charts consume the same deterministic example feed. The [chart library guide](CHART-LIBRARY.md) documents the public API, scale math and teardown contract. The [benchmark](BENCHMARK.md) documents measured behavior and reproduction commands.
