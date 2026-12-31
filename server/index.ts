import express from "express";
import path from "node:path";
import { defineRoom, defineServer } from "colyseus";
import { QuoxelRoom } from "./QuoxelRoom";

export const rooms = {
	quoxel: defineRoom(QuoxelRoom, { map: "e1m1" }),
	arena: defineRoom(QuoxelRoom, { map: "arena" }),
};

export const server = defineServer({
	rooms,
	express: async (app) => {
		app.get("/healthz", (_req, res) => {
			res.json({ ok: true });
		});
		app.get("/api/maps", (_req, res) => {
			res.json({ default: "quoxel", maps: ["quoxel", "arena"] });
		});

		if (process.env.NODE_ENV === "production") {
			const clientDir = path.resolve(process.cwd(), "dist/client");
			app.use(express.static(clientDir));
			// SPA fallback (express 5 wildcard syntax)
			app.get("/{*all}", (_req, res) => {
				res.sendFile(path.join(clientDir, "index.html"));
			});
		}
	},
});

export default server;
