import { Client, type Room } from "@colyseus/sdk";
import { ROOM_NAME } from "../../shared/constants";
import type { EditMessage, EnemyShotMessage, FireMessage, RespawnMessage, RoomState, ShotMessage } from "../../shared/net/schema";

export type NetStatus = "connecting" | "connected" | "offline" | "disconnected";

export class Net {
	readonly client: Client;
	room: Room<unknown, RoomState> | null = null;
	mySessionId = "";
	status: NetStatus = "connecting";
	latencyMs = 0;

	onEdit?: (msg: EditMessage) => void;
	onShot?: (msg: ShotMessage) => void;
	onEnemyShot?: (msg: EnemyShotMessage) => void;
	onRespawn?: (msg: RespawnMessage) => void;
	onState?: (state: RoomState) => void;
	onStatus?: (status: NetStatus) => void;

	constructor() {
		const wsProtocol = location.protocol === "https:" ? "wss" : "ws";
		const endpoint = `${wsProtocol}://${location.host}`;
		this.client = new Client(endpoint);
	}

	private setStatus(status: NetStatus): void {
		this.status = status;
		this.onStatus?.(status);
	}

	async connect(name: string, roomName: string = ROOM_NAME): Promise<void> {
		this.setStatus("connecting");
		try {
			const room = await this.client.joinOrCreate<RoomState>(roomName, { name });
			this.room = room as Room<unknown, RoomState>;
			this.mySessionId = room.sessionId;
			room.onMessage("*", (type, payload) => {
				if (type === "edit") this.onEdit?.(payload as EditMessage);
				else if (type === "shot") this.onShot?.(payload as ShotMessage);
				else if (type === "enemyShot") this.onEnemyShot?.(payload as EnemyShotMessage);
				else if (type === "respawn") this.onRespawn?.(payload as RespawnMessage);
			});
			room.onStateChange((state) => {
				this.onState?.(state);
			});
			room.onLeave(() => {
				this.room = null;
				this.setStatus("disconnected");
			});
			room.onError((code, message) => {
				console.warn("[net] room error", code, message);
			});
			this.setStatus("connected");
			void room.ping((ms) => {
				this.latencyMs = ms;
			});
		} catch (err) {
			console.warn("[net] connect failed, playing offline", err);
			this.room = null;
			this.setStatus("offline");
		}
	}

	get connected(): boolean {
		return this.room !== null;
	}

	sendMove(state: {
		x: number;
		y: number;
		z: number;
		yaw: number;
		pitch: number;
		duck: boolean;
		moving: boolean;
		onGround: boolean;
		weapon: number;
	}): void {
		this.room?.send("move", state);
	}

	sendFire(msg: FireMessage): boolean {
		if (!this.room) return false;
		this.room.send("fire", msg);
		return true;
	}

	get playerCount(): number {
		if (!this.room) return 1;
		const state = this.room.state as RoomState | undefined;
		return state?.players?.size ?? 1;
	}
}
