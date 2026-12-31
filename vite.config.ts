import { defineConfig } from "vite";
import { colyseus } from "colyseus/vite";

export default defineConfig({
	plugins: [
		colyseus({
			serverEntry: "./server/index.ts",
		}),
	],
	server: {
		host: "0.0.0.0",
		port: 5173,
		strictPort: true,
	},
	build: {
		target: "es2022",
		outDir: "dist",
		sourcemap: true,
	},
});
