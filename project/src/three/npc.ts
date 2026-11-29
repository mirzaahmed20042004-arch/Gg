import * as THREE from "three";
import type { CityManager } from "./city";

/* ============================================================================
 * REAL KARACHI NPCs — ordinary people living their lives on the real streets.
 * They walk along real roads, stop to talk with each other (face-to-face),
 * idle around their shops, and at night they go home (disappear) while a few
 * police patrols stay out. Bodies are real-metre scale (~1.7 m tall) with
 * walking leg/arm swing, shalwar-kameez style colours.
 * ========================================================================== */

type NpcState = "walk" | "idle" | "talk";

interface Npc {
  grp: THREE.Group;
  legL: THREE.Mesh;
  legR: THREE.Mesh;
  armL: THREE.Mesh;
  armR: THREE.Mesh;
  state: NpcState;
  target: { x: number; z: number } | null;
  partner: Npc | null;
  timer: number;
  speed: number;
  phase: number;
  police: boolean;
  facing: number;
}

const SHIRTS = [0xf5f2ea, 0xe8dfd0, 0x9ec7d8, 0xd8b26a, 0x7a9a6a, 0xc96f5a, 0x8a7ab8, 0xdf8fa8];
const SKIN = [0xc99b74, 0xa87c56, 0x8a6444, 0xd8ab84];

function buildBody(police: boolean): { grp: THREE.Group; legL: THREE.Mesh; legR: THREE.Mesh; armL: THREE.Mesh; armR: THREE.Mesh } {
  const grp = new THREE.Group();
  const shirtColor = police ? 0x2a3a5c : SHIRTS[Math.floor(Math.random() * SHIRTS.length)];
  const skin = SKIN[Math.floor(Math.random() * SKIN.length)];
  const trouserMat = new THREE.MeshStandardMaterial({ color: police ? 0x1f2c48 : 0x3a3f45, roughness: 0.9 });
  const shirtMat = new THREE.MeshStandardMaterial({ color: shirtColor, roughness: 0.88 });
  const skinMat = new THREE.MeshStandardMaterial({ color: skin, roughness: 0.75 });

  const legGeo = new THREE.CylinderGeometry(0.09, 0.075, 0.78, 6);
  legGeo.translate(0, -0.39, 0);
  const legL = new THREE.Mesh(legGeo, trouserMat);
  legL.position.set(-0.115, 0.82, 0);
  const legR = new THREE.Mesh(legGeo, trouserMat);
  legR.position.set(0.115, 0.82, 0);

  const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.19, 0.21, 0.62, 7), shirtMat);
  torso.position.y = 1.12;
  // kameez flare
  const kameez = new THREE.Mesh(new THREE.CylinderGeometry(0.23, 0.27, 0.3, 7), shirtMat);
  kameez.position.y = 0.92;

  const armGeo = new THREE.CylinderGeometry(0.055, 0.05, 0.56, 5);
  armGeo.translate(0, -0.28, 0);
  const armL = new THREE.Mesh(armGeo, shirtMat);
  armL.position.set(-0.27, 1.36, 0);
  const armR = new THREE.Mesh(armGeo, shirtMat);
  armR.position.set(0.27, 1.36, 0);

  const head = new THREE.Mesh(new THREE.SphereGeometry(0.145, 8, 7), skinMat);
  head.position.y = 1.62;
  const hair = new THREE.Mesh(new THREE.SphereGeometry(0.148, 8, 6, 0, Math.PI * 2, 0, Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x1c1712, roughness: 0.9 }));
  hair.position.y = 1.635;
  if (police) { // cap
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.17, 0.09, 8), new THREE.MeshStandardMaterial({ color: 0x14203a, roughness: 0.8 }));
    cap.position.y = 1.73;
    grp.add(cap);
  } else if (Math.random() < 0.3) { // topi
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.15, 0.1, 8), new THREE.MeshStandardMaterial({ color: 0xe8e2d4, roughness: 0.9 }));
    cap.position.y = 1.72;
    grp.add(cap);
  }

  grp.add(legL, legR, torso, kameez, armL, armR, head, hair);
  return { grp, legL, legR, armL, armR };
}

export class NpcManager {
  private npcs: Npc[] = [];
  private qDummy = 0;

  constructor(
    private scene: THREE.Scene,
    private city: CityManager,
    mobile: boolean
  ) {
    const count = mobile ? 14 : 26;
    for (let i = 0; i < count; i++) {
      const police = i < 3;
      const body = buildBody(police);
      body.grp.visible = false;
      this.scene.add(body.grp);
      this.npcs.push({
        ...body,
        state: "walk",
        target: null,
        partner: null,
        timer: Math.random() * 3,
        speed: 0.9 + Math.random() * 0.6,
        phase: Math.random() * 10,
        police,
        facing: 0,
      });
    }
    void this.qDummy;
  }

  private pickTarget(): { x: number; z: number } | null {
    return this.city.randomRoadPoint(this.px, this.pz);
  }
  private px = 0;
  private pz = 0;

  /** Update all NPCs (call every frame with the player position). */
  update(px: number, pz: number, dt: number, night: boolean) {
    this.px = px;
    this.pz = pz;
    for (const n of this.npcs) {
      // at night most people are home; a few police stay on patrol
      if (night && !n.police) {
        if (n.partner) { n.partner.partner = null; n.partner.state = "walk"; }
        n.partner = null;
        n.state = "walk";
        n.target = null;
        n.grp.visible = false;
        continue;
      }

      // spawn / reposition on a real road near the player
      if (!n.grp.visible || !n.target) {
        const p = this.pickTarget();
        if (!p) { n.grp.visible = false; continue; }
        n.grp.visible = true;
        n.grp.position.set(p.x, 0.02, p.z);
        n.target = this.pickTarget() ?? p;
        n.state = "walk";
        n.timer = 1 + Math.random() * 4;
        continue;
      }

      // despawn if the player wandered far away
      const dxp = n.grp.position.x - px, dzp = n.grp.position.z - pz;
      if (dxp * dxp + dzp * dzp > 210 * 210) {
        n.grp.visible = false;
        n.target = null;
        if (n.partner) { n.partner.partner = null; n.partner.state = "walk"; n.partner.timer = 1; }
        n.partner = null;
        continue;
      }

      const t = n.timer;
      if (n.state === "walk") {
        if (!n.target) { n.state = "idle"; n.timer = 2 + Math.random() * 4; continue; }
        const dx = n.target.x - n.grp.position.x;
        const dz = n.target.z - n.grp.position.z;
        const d = Math.hypot(dx, dz);
        if (d < 1.2) {
          n.state = "idle";
          n.timer = 1.5 + Math.random() * 5;
          continue;
        }
        const step = Math.min(d, n.speed * dt);
        const ux = dx / d, uz = dz / d;
        n.grp.position.x += ux * step;
        n.grp.position.z += uz * step;
        n.facing = Math.atan2(ux, uz);
        n.phase += dt * n.speed * 4.2;
        // walk cycle: legs swing, arms counter-swing, slight bob
        const sw = Math.sin(n.phase);
        n.legL.rotation.x = sw * 0.55;
        n.legR.rotation.x = -sw * 0.55;
        n.armL.rotation.x = -sw * 0.45;
        n.armR.rotation.x = sw * 0.45;
        n.grp.position.y = 0.02 + Math.abs(Math.cos(n.phase)) * 0.035;
        n.timer = t; // walk has no timer
      } else if (n.state === "idle") {
        n.phase += dt * 1.2;
        n.legL.rotation.x *= 1 - Math.min(1, dt * 8);
        n.legR.rotation.x *= 1 - Math.min(1, dt * 8);
        n.armL.rotation.x = Math.sin(n.phase) * 0.06;
        n.armR.rotation.x = -Math.sin(n.phase) * 0.06;
        n.timer = t - dt;
        // maybe find someone nearby to talk with (real street chatter)
        if (n.timer < 2 && Math.random() < dt * 0.6) {
          const other = this.npcs.find(
            (o) => o !== n && o.grp.visible && !o.partner && (o.state === "idle" || o.state === "walk") &&
              o.grp.position.distanceTo(n.grp.position) < 7
          );
          if (other) {
            n.partner = other;
            other.partner = n;
            n.state = "talk";
            other.state = "talk";
            const talkTime = 6 + Math.random() * 10;
            n.timer = talkTime;
            other.timer = talkTime;
            n.target = null;
            other.target = null;
          }
        } else if (n.timer <= 0) {
          n.target = this.pickTarget();
          n.state = "walk";
        }
      } else if (n.state === "talk") {
        // face each other, hands gesture a little
        if (n.partner && n.partner.grp.visible) {
          const dx = n.partner.grp.position.x - n.grp.position.x;
          const dz = n.partner.grp.position.z - n.grp.position.z;
          n.facing = Math.atan2(dx, dz);
          n.phase += dt * 2;
          n.armR.rotation.x = -0.6 + Math.sin(n.phase * 2) * 0.25;
          n.armL.rotation.x = -0.5 + Math.sin(n.phase * 2 + 1) * 0.2;
          n.legL.rotation.x = 0;
          n.legR.rotation.x = 0;
          n.timer = t - dt;
          if (n.timer <= 0) {
            n.partner.partner = null;
            n.partner.state = "walk";
            n.partner.timer = 0.5;
            n.partner = null;
            n.state = "walk";
            n.target = this.pickTarget();
          }
        } else {
          n.partner = null;
          n.state = "idle";
          n.timer = 2;
        }
      }

      // smooth turning toward facing
      if (n.grp.visible) {
        const cur = n.grp.rotation.y;
        let diff = n.facing - cur;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        n.grp.rotation.y = cur + diff * Math.min(1, dt * 9);
      }
    }
  }
}
