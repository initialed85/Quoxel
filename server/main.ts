import { server } from "./index";

const port = Number(process.env.PORT ?? 2567);

await server.listen(port, "0.0.0.0");
console.log(`[quoxel] listening on http://0.0.0.0:${port} (NODE_ENV=${process.env.NODE_ENV ?? "development"})`);
