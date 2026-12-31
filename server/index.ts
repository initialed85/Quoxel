import express from "express";
import path from "node:path";
import { defineRoom, defineServer } from "colyseus";
import { QuoxelRoom } from "./QuoxelRoom";

export const rooms = {
	quoxel: defineRoom(QuoxelRoom),
};

export const server = defineServer({
	rooms,
	express: async (app) => {
		app.get("/healthz", (_req, res) => {
			res.json({ ok: true });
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
