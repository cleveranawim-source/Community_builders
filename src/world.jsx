import React, { useEffect, useRef } from "react";
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { quests, fogSeeds, easterEggs, lostItems, HALF } from "./data/index.js";
import { clamp } from "./lib/utils.js";

const MOVE_SPEED = 9.2;
const SYNC_INTERVAL = 140;

const terrainColors = {
  grass: 0x72d36b,
  moss: 0x9bea7e,
  sand: 0xf0cf80,
  water: 0x5bc7f0,
  path: 0xdcb887,
  plaza: 0xd8d0be,
  bridge: 0xb98a52,
};

const terrainTopColors = {
  grass: 0x91dd78,
  moss: 0x91dd78,
  sand: 0xf7dd9a,
  path: 0xe6c794,
  plaza: 0xe4ddca,
  bridge: 0xcda06a,
};

const POOLS = [
  { x: 22, z: -19, r: 6 },
  { x: -18, z: 26, r: 6 },
];

// 마을 집 후보(방사형 길 사이 각도) — 아래에서 길·장벽·연못과 겹치지 않는 곳만 선별
const HOUSE_CANDIDATES = [
  [15, 3], [-15, 3], [-5, -14], [5, -13], [-1, 13.5], [16, -2], [-16, -2], [13, 10],
  [34.3, 6.9], [-34.5, 6.1], [-6.3, 34.4], [12, 32.9], [8.2, -34], [-12.8, -32.6], [-33.3, -10.8], [27.2, -22],
];
const HOUSE_COLORS = [0xf4a9a0, 0xa8d8f0, 0xf7d794, 0xb8e0b8, 0xd7b8e8, 0xf0c8a0];

function groundHeight(x, z) {
  return Math.sin(x * 0.8) * Math.cos(z * 0.7) * 0.08;
}

// 지형 데이터: 중앙 광장 + 16거점 방사형 길 + 순환로(반지름 24) + 연못/다리
function computeTerrainData() {
  const pathSet = new Set();
  const key = (x, z) => `${x},${z}`;
  const stamp = (x, z) => {
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dz = -1; dz <= 1; dz += 1) pathSet.add(key(x + dx, z + dz));
    }
  };
  quests.forEach((quest) => {
    const [qx, qz] = quest.pos;
    const steps = Math.ceil(Math.hypot(qx, qz));
    for (let i = 0; i <= steps; i += 1) {
      const fx = (qx * i) / steps;
      const fz = (qz * i) / steps;
      // 길은 광장 가장자리부터 시작 (중심 수렴으로 광장이 길로 뒤덮이는 것 방지)
      if (Math.hypot(fx, fz) < 7.5) continue;
      stamp(Math.round(fx), Math.round(fz));
    }
  });
  // 내측·외측 순환로
  [24, 46].forEach((ringRadius) => {
    const ringSteps = Math.ceil(ringRadius * 9);
    for (let i = 0; i < ringSteps; i += 1) {
      const angle = (i / ringSteps) * Math.PI * 2;
      stamp(Math.round(Math.cos(angle) * ringRadius), Math.round(Math.sin(angle) * ringRadius));
    }
  });

  const tiles = [];
  const waterSet = new Set();
  for (let x = -HALF; x <= HALF; x += 1) {
    for (let z = -HALF; z <= HALF; z += 1) {
      const d = Math.sqrt(x * x + z * z);
      if (d > HALF + 0.6) continue;
      const onPath = pathSet.has(key(x, z));
      const inPool = POOLS.some((p) => (x - p.x) ** 2 + (z - p.z) ** 2 < p.r * p.r);
      const nearPool = POOLS.some((p) => (x - p.x) ** 2 + (z - p.z) ** 2 < (p.r + 1.8) ** 2);
      let type = "grass";
      if ((x + 41) ** 2 + (z - 45) ** 2 < 110 || (x - 42) ** 2 + (z - 41) ** 2 < 90) type = "moss";
      if (onPath) type = "path";
      if (d <= 7) type = "plaza";
      if (nearPool && !inPool && !onPath && d > 7) type = "sand";
      if (d > HALF - 2.5) type = "sand";
      if (inPool) type = onPath ? "bridge" : "water";
      if (type === "water") waterSet.add(key(x, z));
      const height =
        type === "water" ? -0.1 :
        type === "bridge" ? 0.06 :
        type === "plaza" ? 0.02 :
        groundHeight(x, z);
      tiles.push({ x, z, type, height });
    }
  }
  return { tiles, pathSet, waterSet };
}

const TERRAIN = computeTerrainData();

// 타일 윗면 높이 (블록 0.42 높이의 위 0.21 + 윗판 0.035) — 발밑 표시를 바닥에 붙일 때 쓴다
const TILE_TOP = new Map(
  TERRAIN.tiles.map((t) => [`${t.x},${t.z}`, t.type === "water" ? t.height + 0.21 : t.height + 0.2675])
);
function tileTopAt(x, z) {
  return TILE_TOP.get(`${Math.round(x)},${Math.round(z)}`) ?? 0.27;
}

// 길·연못·거점·빛장벽·이웃 집과 겹치지 않는 후보만 집으로 확정
function isHouseSpotFree(x, z, placed) {
  const rx = Math.round(x);
  const rz = Math.round(z);
  for (let dx = -2; dx <= 2; dx += 1) {
    for (let dz = -2; dz <= 2; dz += 1) {
      if (TERRAIN.pathSet.has(`${rx + dx},${rz + dz}`)) return false;
    }
  }
  if (POOLS.some((p) => Math.hypot(x - p.x, z - p.z) < p.r + 3.5)) return false;
  if (quests.some((q) => Math.hypot(x - q.pos[0], z - q.pos[1]) < 6)) return false;
  if (fogSeeds.some((f) => Math.hypot(x - f.x, z - f.z) < 3.4)) return false;
  if (placed.some((h) => Math.hypot(x - h[0], z - h[1]) < 7)) return false;
  return true;
}

const HOUSES = HOUSE_CANDIDATES.reduce((placed, [x, z], index) => {
  if (placed.length < 9 && isHouseSpotFree(x, z, placed)) {
    placed.push([x, z, HOUSE_COLORS[index % HOUSE_COLORS.length]]);
  }
  return placed;
}, []);

// 보물찾기: 길에서 벗어난 곳에 숨겨 두는 '마음 조각' 24개
export const treasureSeeds = (() => {
  const rand = mulberry32(777123);
  const spots = [];
  let tries = 0;
  while (spots.length < 24 && tries < 6000) {
    tries += 1;
    const x = (rand() * 2 - 1) * (HALF - 6);
    const z = (rand() * 2 - 1) * (HALF - 6);
    const d = Math.hypot(x, z);
    if (d < 10 || d > HALF - 6) continue;
    const rx = Math.round(x);
    const rz = Math.round(z);
    let onPath = false;
    for (let dx = -1; dx <= 1 && !onPath; dx += 1) {
      for (let dz = -1; dz <= 1; dz += 1) {
        if (TERRAIN.pathSet.has(`${rx + dx},${rz + dz}`)) {
          onPath = true;
          break;
        }
      }
    }
    if (onPath) continue;
    if (POOLS.some((p) => Math.hypot(x - p.x, z - p.z) < p.r + 2)) continue;
    if (quests.some((q) => Math.hypot(x - q.pos[0], z - q.pos[1]) < 5)) continue;
    if (fogSeeds.some((f) => Math.hypot(x - f.x, z - f.z) < 2.2)) continue;
    if (HOUSES.some((h) => Math.hypot(x - h[0], z - h[1]) < 2.8)) continue;
    if (spots.some((s) => Math.hypot(s.x - x, s.z - z) < 7)) continue;
    spots.push({ id: `treasure-${spots.length + 1}`, x: Math.round(x * 10) / 10, z: Math.round(z * 10) / 10 });
  }
  return spots;
})();

function mat(color, options = {}) {
  return new THREE.MeshStandardMaterial({
    color,
    roughness: 0.68,
    metalness: 0.02,
    ...options,
  });
}

function lerpAngle(current, target, t) {
  const delta = ((target - current + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
  return current + delta * t;
}

function easeOutBack(x) {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * (x - 1) ** 3 + c1 * (x - 1) ** 2;
}

// 청키(복셀풍) 캐릭터: 얼굴·앞머리·발끝은 앞(-z), 뒷머리·백팩은 뒤(+z)로
// 앞뒤가 한눈에 구분되고, 팔다리는 어깨/골반 피벗으로 걷기 애니메이션이 가능하다.
// rich(3인칭에서만 켠다): 뒤에서 가까이 봐도 사람으로 읽히게 뒷머리·귀·모자 끈·배낭을 다듬고,
// 어두운 안개 속에서 머리·옷이 까맣게 뭉개지지 않도록 제 색을 조금 띄운다.
// (위에서 보는 화면은 rich 를 켜지 않아 예전 모습 그대로다)
function createCharacterModel({ color, hair = 0x26314d, player = false, rich = false }) {
  const group = new THREE.Group();
  const lift = (c, k) => (rich ? { emissive: new THREE.Color(c), emissiveIntensity: k } : {});
  const box = (w, h, d, x, y, z) => {
    const g = new THREE.BoxGeometry(w, h, d);
    g.translate(x, y, z);
    return g;
  };
  const skinMat = mat(0xffd9bd, { roughness: 0.72, ...lift(0xb9794f, 0.22) });
  const outfitMat = mat(color, { roughness: 0.6, ...lift(color, 0.16) });
  const pantsMat = mat(0x2b3a55, { roughness: 0.75, ...lift(0x2b3a55, 0.5) });
  const hairMat = mat(hair, { roughness: 0.85, ...lift(hair, 0.7) });
  const shoeMat = mat(0x212c3f, { roughness: 0.55, ...lift(0x212c3f, 0.5) });
  const scleraMat = mat(0xffffff, { roughness: 0.3 });
  const pupilMat = mat(0x141d2e, { roughness: 0.3 });
  const browMat = mat(0x2a2016, { roughness: 0.6 });
  const smileMat = mat(0xc65b66, { roughness: 0.5 });
  const blushMat = new THREE.MeshBasicMaterial({ color: 0xff9d9d, transparent: true, opacity: 0.5 });
  const capMat = mat(0xf59e0b, { roughness: 0.55, ...lift(0xf59e0b, 0.16) });
  const packMat = mat(0xef4444, { roughness: 0.6, ...lift(0xef4444, 0.16) });

  let ring = null;
  const shadow = new THREE.Mesh(
    new THREE.CircleGeometry(0.52, 36),
    new THREE.MeshBasicMaterial({ color: 0x223044, transparent: true, opacity: 0.2 })
  );
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = 0.03;

  const legGeo = new THREE.BoxGeometry(0.2, 0.34, 0.24);
  legGeo.translate(0, -0.17, 0);
  const footGeo = new THREE.BoxGeometry(0.22, 0.12, 0.34);
  footGeo.translate(0, -0.4, -0.06);

  const makeLeg = (x) => {
    const leg = new THREE.Group();
    const upper = new THREE.Mesh(legGeo, pantsMat);
    upper.castShadow = true;
    const foot = new THREE.Mesh(footGeo, shoeMat);
    foot.castShadow = true;
    leg.add(upper, foot);
    leg.position.set(x, 0.46, 0);
    return leg;
  };
  const leftLeg = makeLeg(-0.15);
  const rightLeg = makeLeg(0.15);

  const body = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.54, 0.4), outfitMat);
  body.position.y = 0.73;
  body.castShadow = true;
  const placket = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.46, 0.02), mat(0xf8fafc, { roughness: 0.5 }));
  placket.position.set(0, 0.73, -0.205);

  const armGeo = new THREE.BoxGeometry(0.17, 0.42, 0.21);
  armGeo.translate(0, -0.18, 0);
  const handGeo = new THREE.SphereGeometry(0.095, 12, 10);
  handGeo.translate(0, -0.42, 0);

  const makeArm = (x) => {
    const arm = new THREE.Group();
    const sleeve = new THREE.Mesh(armGeo, outfitMat);
    sleeve.castShadow = true;
    const hand = new THREE.Mesh(handGeo, skinMat);
    hand.castShadow = true;
    arm.add(sleeve, hand);
    arm.position.set(x, 0.96, 0);
    return arm;
  };
  const leftArm = makeArm(-0.41);
  const rightArm = makeArm(0.41);

  const head = new THREE.Group();
  head.position.y = 1.02;

  // rich: 귀를 얼굴 덩어리에 합친다 (그리기 횟수는 그대로)
  const faceGeo = rich
    ? mergeGeometries([
        new THREE.BoxGeometry(0.66, 0.58, 0.6),
        box(0.07, 0.15, 0.12, -0.35, -0.04, -0.03),
        box(0.07, 0.15, 0.12, 0.35, -0.04, -0.03),
      ])
    : new THREE.BoxGeometry(0.66, 0.58, 0.6);
  const face = new THREE.Mesh(faceGeo, skinMat);
  face.position.y = 0.29;
  face.castShadow = true;

  const hairTop = new THREE.Mesh(new THREE.BoxGeometry(0.72, 0.26, 0.66), hairMat);
  hairTop.position.set(0, 0.56, 0);
  hairTop.castShadow = true;
  // rich: 통짜 판 대신 짧은 단발 — 목덜미가 보이고 머리끝이 들쭉날쭉하다 (한 덩어리로 합침)
  const hairBack = new THREE.Mesh(
    rich
      ? mergeGeometries([
          box(0.72, 0.3, 0.18, 0, 0.1, 0), // 뒤통수
          box(0.2, 0.1, 0.16, -0.25, -0.09, 0), // 머리끝: 왼쪽
          box(0.24, 0.15, 0.17, 0, -0.11, 0.005), // 가운데(조금 길게)
          box(0.2, 0.08, 0.16, 0.25, -0.08, 0), // 오른쪽
          box(0.06, 0.25, 0.2, -0.345, 0.08, -0.13), // 옆머리
          box(0.06, 0.25, 0.2, 0.345, 0.08, -0.13),
        ])
      : new THREE.BoxGeometry(0.72, 0.5, 0.18),
    hairMat
  );
  hairBack.position.set(0, 0.28, 0.26);
  hairBack.castShadow = true;
  const fringe = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.13, 0.08), hairMat);
  fringe.position.set(0, 0.47, -0.29);

  const eyeGeoWhite = new THREE.CircleGeometry(0.085, 20);
  const eyeGeoPupil = new THREE.CircleGeometry(0.048, 16);
  const eyeGeoLight = new THREE.CircleGeometry(0.018, 10);
  const faceZ = -0.302;
  const makeEye = (x) => {
    const eye = new THREE.Group();
    const sclera = new THREE.Mesh(eyeGeoWhite, scleraMat);
    const pupil = new THREE.Mesh(eyeGeoPupil, pupilMat);
    pupil.position.z = -0.004;
    const light = new THREE.Mesh(eyeGeoLight, scleraMat);
    light.position.set(0.022, 0.024, -0.008);
    eye.add(sclera, pupil, light);
    eye.position.set(x, 0.31, faceZ);
    eye.rotation.y = Math.PI;
    return eye;
  };
  const leftEye = makeEye(-0.16);
  const rightEye = makeEye(0.16);

  const browGeo = new THREE.BoxGeometry(0.14, 0.035, 0.02);
  const leftBrow = new THREE.Mesh(browGeo, browMat);
  leftBrow.position.set(-0.16, 0.45, faceZ);
  const rightBrow = new THREE.Mesh(browGeo, browMat);
  rightBrow.position.set(0.16, 0.45, faceZ);

  const smile = new THREE.Mesh(new THREE.TorusGeometry(0.085, 0.016, 8, 20, Math.PI), smileMat);
  smile.position.set(0, 0.16, faceZ);
  smile.rotation.z = Math.PI;

  const blushGeo = new THREE.CircleGeometry(0.055, 12);
  const leftBlush = new THREE.Mesh(blushGeo, blushMat);
  leftBlush.position.set(-0.24, 0.18, faceZ);
  leftBlush.rotation.y = Math.PI;
  const rightBlush = new THREE.Mesh(blushGeo, blushMat);
  rightBlush.position.set(0.24, 0.18, faceZ);
  rightBlush.rotation.y = Math.PI;

  head.add(face, hairTop, hairBack, fringe, leftEye, rightEye, leftBrow, rightBrow, smile, leftBlush, rightBlush);
  if (rich) {
    // 머릿결: 뒤통수에 한 줄 밝은 윤기
    const sheen = new THREE.Color(hair).lerp(new THREE.Color(0xffffff), 0.13);
    const shine = new THREE.Mesh(
      mergeGeometries([box(0.34, 0.028, 0.012, -0.04, 0.44, 0.352), box(0.12, 0.022, 0.012, 0.1, 0.385, 0.352)]),
      mat(sheen, { roughness: 0.5, emissive: sheen, emissiveIntensity: 0.16 })
    );
    head.add(shine);
  }

  group.add(shadow, leftLeg, rightLeg, body, placket, leftArm, rightArm, head);

  if (player) {
    const capTop = new THREE.Mesh(new THREE.BoxGeometry(0.74, 0.2, 0.68), capMat);
    capTop.position.set(0, 0.62, 0);
    capTop.castShadow = true;
    const brim = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.06, 0.3), capMat);
    brim.position.set(0, 0.53, -0.46);
    head.add(capTop, brim);

    const pack = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.44, 0.22), packMat);
    pack.position.set(0, 0.78, 0.3);
    pack.castShadow = true;
    const pocket = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.2, 0.06), mat(0xfca5a5, { roughness: 0.6, ...lift(0xfca5a5, 0.14) }));
    pocket.position.set(0, 0.68, 0.43);
    group.add(pack, pocket);

    if (rich) {
      // 모자: 꼭지 단추 + 뒤쪽 조임 끈
      const capTrim = new THREE.Mesh(
        mergeGeometries([box(0.15, 0.05, 0.15, 0, 0.745, 0), box(0.3, 0.04, 0.03, 0, 0.555, 0.345)]),
        mat(0xfff1c9, { roughness: 0.5, ...lift(0xfff1c9, 0.22) })
      );
      head.add(capTrim);
      // 배낭: 덮개 + 옆 주머니 (한 덩어리)
      const packTrim = new THREE.Mesh(
        mergeGeometries([
          box(0.43, 0.13, 0.25, 0, 0.965, 0.3),
          box(0.07, 0.2, 0.15, -0.235, 0.69, 0.3),
          box(0.07, 0.2, 0.15, 0.235, 0.69, 0.3),
        ]),
        mat(0xc93434, { roughness: 0.62, ...lift(0xc93434, 0.18) })
      );
      packTrim.castShadow = true;
      // 어두운 길에서 등이 보이도록 빛을 받는 띠
      const band = new THREE.Mesh(
        box(0.3, 0.04, 0.02, 0, 0.855, 0.42),
        mat(0xfff3b0, { roughness: 0.3, emissive: new THREE.Color(0xffe08a), emissiveIntensity: 0.9 })
      );
      group.add(packTrim, band);
    }

    const tri = new THREE.Shape();
    tri.moveTo(-0.16, 0);
    tri.lineTo(0.16, 0);
    tri.lineTo(0, 0.34);
    const arrowGeo = new THREE.ShapeGeometry(tri);
    arrowGeo.rotateX(-Math.PI / 2);
    const arrow = new THREE.Mesh(
      arrowGeo,
      new THREE.MeshBasicMaterial({ color: 0xfacc15, transparent: true, opacity: 0.55, depthWrite: false })
    );
    arrow.position.set(0, 0.045, -0.62);
    group.add(arrow);

    // 내 캐릭터 발밑 링: 밝은 광장 바닥과 노란 옷이 비슷해 묻히지 않도록 짙은 청록 테두리
    // (높이는 매 프레임 발밑 타일 윗면에 맞춘다 → tileTopAt)
    ring = new THREE.Mesh(
      new THREE.RingGeometry(0.5, 0.62, 48),
      new THREE.MeshBasicMaterial({ color: 0x236856, transparent: true, opacity: 0.8, depthWrite: false })
    );
    ring.rotation.x = -Math.PI / 2;
    ring.renderOrder = 3;
    group.add(ring);
  }

  group.scale.setScalar(player ? 1.04 : 0.94);
  return {
    group,
    parts: { leftArm, rightArm, leftLeg, rightLeg, body, head, ring },
  };
}

// 3인칭 전용: 「신뢰의 빛」이 어디서 나오는지 보이도록 배낭에 꽂은 작은 등불
function createTrustLantern(glowTex) {
  const group = new THREE.Group();
  const woodMat = mat(0x7a5632, { roughness: 0.8, emissive: new THREE.Color(0x7a5632), emissiveIntensity: 0.3 });
  const box = (w, h, d, x, y, z) => {
    const g = new THREE.BoxGeometry(w, h, d);
    g.translate(x, y, z);
    return g;
  };
  // 막대 + 가로대 (한 덩어리)
  const frame = new THREE.Mesh(mergeGeometries([box(0.045, 1.12, 0.045, 0, 0.56, 0), box(0.3, 0.04, 0.04, 0.12, 1.12, 0)]), woodMat);
  frame.castShadow = true;
  const pivot = new THREE.Group(); // 가로대 끝에 매달려 살짝 흔들린다
  pivot.position.set(0.24, 1.11, 0);
  const capGeo = new THREE.ConeGeometry(0.135, 0.09, 4);
  capGeo.rotateY(Math.PI / 4);
  capGeo.translate(0, -0.085, 0);
  const metal = new THREE.Mesh(
    mergeGeometries([box(0.016, 0.07, 0.016, 0, -0.035, 0), capGeo, box(0.18, 0.03, 0.18, 0, -0.325, 0)]),
    mat(0x4a3b2a, { roughness: 0.6, emissive: new THREE.Color(0x6b4a2b), emissiveIntensity: 0.4 })
  );
  const flameMat = new THREE.MeshBasicMaterial({ color: 0xffe2a0, fog: false });
  const flame = new THREE.Mesh(box(0.17, 0.2, 0.17, 0, -0.22, 0), flameMat);
  const glow = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: glowTex, color: 0xffc777, transparent: true, opacity: 0.95, depthWrite: false, blending: THREE.AdditiveBlending, fog: false })
  );
  glow.position.set(0, -0.22, 0);
  glow.scale.set(2.4, 2.4, 1);
  pivot.add(metal, flame, glow);
  group.add(frame, pivot);
  return { group, pivot, glow, flameMat };
}

function createFogModel() {
  const group = new THREE.Group();
  const crystalMat = mat(0x6d7488, {
    roughness: 0.24,
    transparent: true,
    opacity: 0.86,
    emissive: new THREE.Color(0x7c8cff),
    emissiveIntensity: 0.26,
  });
  const core = new THREE.Mesh(new THREE.OctahedronGeometry(0.78, 1), crystalMat);
  core.scale.set(0.9, 1.45, 0.9);
  core.position.y = 0.15;
  core.castShadow = true;
  const shardA = new THREE.Mesh(new THREE.OctahedronGeometry(0.48, 0), crystalMat);
  shardA.position.set(-0.62, -0.05, 0.08);
  shardA.scale.set(0.75, 1.25, 0.75);
  shardA.rotation.z = -0.34;
  shardA.castShadow = true;
  const shardB = new THREE.Mesh(new THREE.OctahedronGeometry(0.42, 0), crystalMat);
  shardB.position.set(0.58, -0.08, -0.06);
  shardB.scale.set(0.72, 1.1, 0.72);
  shardB.rotation.z = 0.28;
  shardB.castShadow = true;
  const ringMat = mat(0x9aa3b8, {
    transparent: true,
    opacity: 0.62,
    emissive: new THREE.Color(0x8ba0ff),
    emissiveIntensity: 0.35,
  });
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.98, 0.035, 10, 64), ringMat);
  ring.rotation.x = Math.PI / 2;
  ring.position.y = -0.54;
  group.add(core, shardA, shardB, ring);
  group.position.y = 1.05;
  return { group, mats: [crystalMat, ringMat] };
}

// 안개 빌런: 어두운 보라 안개 유령. 진정(스턴) 시 밝게 변한다.
function createVillainModel() {
  const group = new THREE.Group();
  const bodyMat = mat(0x5a4a7a, {
    roughness: 0.5,
    transparent: true,
    opacity: 0.92,
    emissive: new THREE.Color(0x3a2f55),
    emissiveIntensity: 0.4,
  });
  const body = new THREE.Mesh(new THREE.SphereGeometry(0.7, 20, 16), bodyMat);
  body.scale.set(1, 1.15, 1);
  body.castShadow = true;
  const spikeMat = mat(0x4a3a6a, { roughness: 0.6, transparent: true, opacity: 0.78 });
  [-0.45, -0.15, 0.15, 0.45].forEach((x, i) => {
    const spike = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.5, 8), spikeMat);
    spike.position.set(x, -0.7 - (i % 2) * 0.1, 0);
    spike.rotation.x = Math.PI;
    group.add(spike);
  });
  const eyeMat = mat(0xfff0d0, { emissive: new THREE.Color(0xffe0a0), emissiveIntensity: 0.6, roughness: 0.3 });
  const leftEye = new THREE.Mesh(new THREE.SphereGeometry(0.1, 10, 8), eyeMat);
  leftEye.position.set(-0.22, 0.12, -0.6);
  leftEye.scale.set(1, 0.6, 1);
  const rightEye = leftEye.clone();
  rightEye.position.x = 0.22;
  const ring = new THREE.Mesh(
    new THREE.TorusGeometry(0.85, 0.05, 8, 40),
    mat(0x8b7bb5, { transparent: true, opacity: 0.5, emissive: new THREE.Color(0x6d5a9c), emissiveIntensity: 0.4 })
  );
  ring.rotation.x = Math.PI / 2;
  ring.position.y = -0.2;
  group.add(body, leftEye, rightEye, ring);
  return { group, bodyMat, ring };
}

// 마음 조각(보물): 반짝이는 작은 하트
// 씬 dispose와 함께 정리되도록 캐시 없이 매번 생성한다 (24개, 비용 미미)
function createTreasureMesh() {
  const shape = new THREE.Shape();
  shape.moveTo(0, 0.35);
  shape.bezierCurveTo(0, 0.6, -0.35, 0.6, -0.35, 0.3);
  shape.bezierCurveTo(-0.35, 0.05, 0, -0.05, 0, -0.35);
  shape.bezierCurveTo(0, -0.05, 0.35, 0.05, 0.35, 0.3);
  shape.bezierCurveTo(0.35, 0.6, 0, 0.6, 0, 0.35);
  const treasureGeo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.12,
    bevelEnabled: true,
    bevelSize: 0.03,
    bevelThickness: 0.03,
    bevelSegments: 2,
  });
  treasureGeo.center();
  const treasureMat = mat(0xff6b9d, {
    emissive: new THREE.Color(0xff4d88),
    emissiveIntensity: 0.85,
    roughness: 0.28,
  });
  const group = new THREE.Group();
  const heart = new THREE.Mesh(treasureGeo, treasureMat);
  heart.scale.setScalar(0.55);
  heart.castShadow = true;
  const glow = new THREE.Mesh(
    new THREE.CircleGeometry(0.32, 20),
    new THREE.MeshBasicMaterial({ color: 0xff9dbd, transparent: true, opacity: 0.28, depthWrite: false })
  );
  glow.rotation.x = -Math.PI / 2;
  glow.position.y = -0.72;
  group.add(heart, glow);
  return group;
}

// 숨은 NPC를 감싸는 안개 고치 + 물음표 표식
let questionTexture = null;
function getQuestionTexture() {
  if (questionTexture) return questionTexture;
  const canvas = document.createElement("canvas");
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext("2d");
  ctx.beginPath();
  ctx.arc(64, 64, 54, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(15, 23, 42, 0.78)";
  ctx.fill();
  ctx.lineWidth = 6;
  ctx.strokeStyle = "rgba(255, 255, 255, 0.85)";
  ctx.stroke();
  ctx.fillStyle = "#ffffff";
  ctx.font = "900 74px sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("?", 64, 68);
  questionTexture = new THREE.CanvasTexture(canvas);
  return questionTexture;
}

// 이모지를 캔버스 텍스처로 구운 스프라이트 (분실물·들고다니기·주인 표식용)
const emojiTextureCache = new globalThis.Map();
function getEmojiTexture(emoji) {
  if (emojiTextureCache.has(emoji)) return emojiTextureCache.get(emoji);
  const canvas = document.createElement("canvas");
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext("2d");
  ctx.font = "96px sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(emoji, 64, 72);
  const tex = new THREE.CanvasTexture(canvas);
  emojiTextureCache.set(emoji, tex);
  return tex;
}
function makeEmojiSprite(emoji, size = 1) {
  const spriteMat = new THREE.SpriteMaterial({ map: getEmojiTexture(emoji), transparent: true, depthWrite: false });
  const sprite = new THREE.Sprite(spriteMat);
  sprite.scale.set(size, size, 1);
  return sprite;
}

// 땅에 떨어진 분실물 마커: 이모지 + 물음표 + 바닥 링 (누가 흘렸지?) — 작게
function createLostMarker(emoji) {
  const group = new THREE.Group();
  const item = makeEmojiSprite(emoji, 0.7);
  item.position.y = 0.72;
  const q = new THREE.Sprite(new THREE.SpriteMaterial({ map: getQuestionTexture(), transparent: true, depthWrite: false }));
  q.scale.set(0.42, 0.42, 1);
  q.position.y = 1.42;
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(0.32, 0.4, 24),
    new THREE.MeshBasicMaterial({ color: 0xffd98a, transparent: true, opacity: 0.45, side: THREE.DoubleSide, depthWrite: false })
  );
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.05;
  group.add(item, q, ring);
  return { group, item, q };
}

// [맛보기] 어두운 안개 뭉치 그림: 흐린 덩어리 여러 개를 겹쳐 울퉁불퉁한 안개 띠를 만든다
function makeMistTexture() {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext("2d");
  const rand = mulberry32(77);
  for (let i = 0; i < 11; i += 1) {
    const r = 40 + rand() * 36;
    const x = 128 + (rand() - 0.5) * 100;
    const y = 128 + (rand() - 0.5) * 68;
    const grad = ctx.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, "rgba(255,255,255,0.34)");
    grad.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 256, 256);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
// [맛보기] 둥근 빛 그림 (ring=true 면 가장자리만 밝은 물결 띠)
function makeGlowTexture(ring = false) {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext("2d");
  const grad = ctx.createRadialGradient(128, 128, 0, 128, 128, 128);
  if (ring) {
    grad.addColorStop(0, "rgba(255,255,255,0)");
    grad.addColorStop(0.55, "rgba(255,255,255,0.05)");
    grad.addColorStop(0.86, "rgba(255,255,255,0.9)");
    grad.addColorStop(1, "rgba(255,255,255,0)");
  } else {
    grad.addColorStop(0, "rgba(255,255,255,1)");
    grad.addColorStop(0.25, "rgba(255,255,255,0.55)");
    grad.addColorStop(0.6, "rgba(255,255,255,0.14)");
    grad.addColorStop(1, "rgba(255,255,255,0)");
  }
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 256);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createMistCocoon() {
  const group = new THREE.Group();
  const material = new THREE.MeshStandardMaterial({
    color: 0xe3e9f2,
    transparent: true,
    opacity: 0.82,
    roughness: 1,
    metalness: 0,
  });
  const geo = new THREE.SphereGeometry(1, 14, 10);
  [
    [0, 0.75, 0, 0.95],
    [0.72, 0.55, 0.25, 0.62],
    [-0.68, 0.6, -0.12, 0.66],
    [0.18, 0.5, 0.7, 0.56],
    [-0.24, 0.55, -0.66, 0.6],
    [0, 1.5, 0, 0.62],
  ].forEach(([x, y, z, s]) => {
    const puff = new THREE.Mesh(geo, material);
    puff.position.set(x, y, z);
    puff.scale.setScalar(s);
    group.add(puff);
  });
  const spriteMat = new THREE.SpriteMaterial({ map: getQuestionTexture(), transparent: true, depthWrite: false });
  const sprite = new THREE.Sprite(spriteMat);
  sprite.scale.set(0.85, 0.85, 1);
  sprite.position.y = 2.55;
  group.add(sprite);
  return { group, material, sprite };
}

// ── 발열 완화: 구역 나누기 ──────────────────────────────────────────
// InstancedMesh 는 묶음 전체를 한 덩어리로 보고 "화면에 걸리는가"를 판정한다.
// 지도 전체(141×141)를 한 묶음으로 두면 화면에 5%만 보여도 매 프레임 전부 그리게 되므로,
// 구역(size×size)별 묶음으로 나눠 화면·그림자 범위 밖 구역은 three.js 가 통째로 건너뛰게 한다.
// place(mesh, i, item, index): i = 구역 안 순번, index = 원래 목록의 순번(색 고르기에 씀)
const TERRAIN_CHUNK = 16;
const DECOR_CHUNK = 32;
function addInstancedByChunk(scene, { geometry, material, items, size, xz, place, perChunk, cast = false, receive = false }) {
  const meshes = [];
  const buckets = new Map();
  items.forEach((item, index) => {
    const [x, z] = xz(item);
    const key = `${Math.floor((x + HALF) / size)},${Math.floor((z + HALF) / size)}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = [];
      buckets.set(key, bucket);
    }
    bucket.push([item, index]);
  });
  buckets.forEach((bucket) => {
    // perChunk: 구역마다 타일별 값(땅 질감 칸 위치 등)을 따로 실어야 할 때 구역용 도형을 만든다
    const mesh = new THREE.InstancedMesh(perChunk ? perChunk(geometry, bucket) : geometry, material, bucket.length);
    bucket.forEach(([item, index], i) => place(mesh, i, item, index));
    mesh.castShadow = cast;
    mesh.receiveShadow = receive;
    mesh.matrixAutoUpdate = false; // 움직이지 않는 묶음: 매 프레임 행렬 계산 생략
    mesh.computeBoundingSphere(); // 구역 크기에 맞는 판정 범위
    mesh.userData.chunk = true;
    scene.add(mesh);
    meshes.push(mesh);
  });
  return meshes;
}

// ── 땅 질감 (2026-11-28) ─────────────────────────────────────────────
// 그림 한 장(assets/ground.webp)에 땅 6종을 묶어 두고, 타일 윗판이 자기 종류의 한 칸을 읽는다.
// 종류마다 4×4 타일 크기의 무늬라서 이웃 타일로 무늬가 이어진다(이음매는 타일 사이 틈에 가려진다).
// 그림 한 장 + 재질 하나라 그리기 횟수는 그대로다. 그림을 못 읽으면 예전처럼 단색으로 남는다.
const GROUND_TEX = { url: `${import.meta.env.BASE_URL}assets/ground.webp`, W: 1632, H: 1088, box: 544, gutter: 16, cell: 128, K: 4 };
const GROUND_TYPES = ["grass", "moss", "sand", "path", "plaza", "bridge"];

function groundChunkGeometry(base, bucket) {
  const geo = new THREE.BufferGeometry();
  geo.setIndex(base.index);
  geo.setAttribute("position", base.attributes.position);
  geo.setAttribute("normal", base.attributes.normal);
  geo.setAttribute("uv", base.attributes.uv);
  const { W, H, box, gutter, cell, K } = GROUND_TEX;
  const off = new Float32Array(bucket.length * 2);
  bucket.forEach(([tile], i) => {
    const t = Math.max(0, GROUND_TYPES.indexOf(tile.type));
    const cx = ((tile.x % K) + K) % K;
    const cz = ((tile.z % K) + K) % K;
    off[i * 2] = ((t % 3) * box + gutter + cx * cell) / W;
    off[i * 2 + 1] = (Math.floor(t / 3) * box + gutter + cz * cell) / H;
  });
  geo.setAttribute("tileOff", new THREE.InstancedBufferAttribute(off, 2));
  return geo;
}

function groundTopMaterial() {
  const material = mat(0xffffff, { roughness: 0.82 });
  const { W, H, cell } = GROUND_TEX;
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec2 tileOff;")
      .replace(
        "#include <uv_vertex>",
        `#include <uv_vertex>
#ifdef USE_MAP
  vMapUv = tileOff + (position.xz + 0.5) * vec2(${(cell / W).toFixed(8)}, ${(cell / H).toFixed(8)});
#endif`
      );
  };
  material.customProgramCacheKey = () => "ground-top";
  return material;
}

// 그림을 다 읽은 뒤에 윗판에 입힌다. alive(): 화면이 이미 닫혔으면 버린다.
function applyGroundTexture(material, meshes, { anisotropy = 1, alive = () => true, onReady } = {}) {
  new THREE.TextureLoader().load(
    GROUND_TEX.url,
    (tex) => {
      if (!alive()) {
        tex.dispose();
        return;
      }
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.flipY = false;
      tex.anisotropy = anisotropy;
      tex.needsUpdate = true;
      material.map = tex;
      material.needsUpdate = true;
      // 그림에 색이 들어 있으므로 타일별 단색은 흰색으로 돌린다
      meshes.forEach((mesh) => {
        if (!mesh.instanceColor) return;
        mesh.instanceColor.array.fill(1);
        mesh.instanceColor.needsUpdate = true;
      });
      onReady?.(tex);
    },
    undefined,
    () => {} // 못 읽으면 단색 그대로
  );
}

// 지형은 타일 수천 개를 InstancedMesh로 묶어 드로우콜과 재질 수를 최소화한다.
function buildTerrain(scene) {
  const blockGeo = new THREE.BoxGeometry(1, 0.42, 1);
  const edgeGeo = new THREE.BoxGeometry(0.92, 0.035, 0.92);
  const matrix = new THREE.Matrix4();
  const color = new THREE.Color();
  const tileXZ = (tile) => [tile.x, tile.z];

  const land = TERRAIN.tiles.filter((tile) => tile.type !== "water");
  const water = TERRAIN.tiles.filter((tile) => tile.type === "water");

  // 땅 종류(풀·길·광장…)는 색만 다르고 재질은 같아서, 흰 재질에 타일별 색을 입힌다
  // (종류마다 묶음을 따로 두면 구역 수만큼 그리기 횟수가 늘어난다)
  addInstancedByChunk(scene, {
    geometry: blockGeo,
    material: mat(0xffffff, { roughness: 0.78, metalness: 0 }),
    items: land,
    size: TERRAIN_CHUNK,
    xz: tileXZ,
    cast: true,
    receive: true,
    place: (mesh, i, tile) => {
      matrix.setPosition(tile.x, tile.height, tile.z);
      mesh.setMatrixAt(i, matrix);
      mesh.setColorAt(i, color.setHex(terrainColors[tile.type]));
    },
  });
  const topMaterial = groundTopMaterial();
  const topMeshes = addInstancedByChunk(scene, {
    geometry: edgeGeo,
    material: topMaterial,
    items: land,
    size: TERRAIN_CHUNK,
    xz: tileXZ,
    receive: true,
    perChunk: groundChunkGeometry,
    place: (mesh, i, tile) => {
      matrix.setPosition(tile.x, tile.height + 0.23, tile.z);
      mesh.setMatrixAt(i, matrix);
      mesh.setColorAt(i, color.setHex(terrainTopColors[tile.type]));
    },
  });
  addInstancedByChunk(scene, {
    geometry: blockGeo,
    material: mat(terrainColors.water, {
      roughness: 0.26,
      metalness: 0.02,
      transparent: true,
      opacity: 0.68,
      emissive: new THREE.Color(0x1b7fb3),
      emissiveIntensity: 0.1,
    }),
    items: water,
    size: TERRAIN_CHUNK,
    xz: tileXZ,
    receive: true,
    place: (mesh, i, tile) => {
      matrix.setPosition(tile.x, tile.height, tile.z);
      mesh.setMatrixAt(i, matrix);
    },
  });
  return { topMaterial, topMeshes };
}

function mulberry32(seed) {
  let a = seed;
  return function next() {
    a += 0x6d2b79f5;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function isDecorBlocked(x, z) {
  const d = Math.hypot(x, z);
  if (d > HALF - 4 || d < 8.5) return true;
  const rx = Math.round(x);
  const rz = Math.round(z);
  for (let dx = -1; dx <= 1; dx += 1) {
    for (let dz = -1; dz <= 1; dz += 1) {
      if (TERRAIN.pathSet.has(`${rx + dx},${rz + dz}`)) return true;
    }
  }
  if (POOLS.some((p) => Math.hypot(x - p.x, z - p.z) < p.r + 2)) return true;
  if (quests.some((q) => Math.hypot(x - q.pos[0], z - q.pos[1]) < 4.5)) return true;
  if (fogSeeds.some((f) => Math.hypot(x - f.x, z - f.z) < 2.4)) return true;
  if (HOUSES.some((h) => Math.hypot(x - h[0], z - h[1]) < 3.6)) return true;
  return false;
}

function buildHouse(scene, x, z, bodyColor) {
  const group = new THREE.Group();
  const body = new THREE.Mesh(new THREE.BoxGeometry(2.6, 1.6, 2.2), mat(bodyColor, { roughness: 0.72 }));
  body.position.y = 1.0;
  body.castShadow = true;
  body.receiveShadow = true;
  const roof = new THREE.Mesh(new THREE.ConeGeometry(2.15, 1.3, 4), mat(0xc95f4b, { roughness: 0.7 }));
  roof.position.y = 2.42;
  roof.rotation.y = Math.PI / 4;
  roof.castShadow = true;
  const door = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.9, 0.08), mat(0x7a5230, { roughness: 0.8 }));
  door.position.set(0, 0.68, -1.12);
  const windowMat = mat(0xffe9a8, { emissive: new THREE.Color(0xffd166), emissiveIntensity: 0.55, roughness: 0.4 });
  const windowGeo = new THREE.BoxGeometry(0.5, 0.5, 0.06);
  const leftWindow = new THREE.Mesh(windowGeo, windowMat);
  leftWindow.position.set(-0.75, 1.15, -1.12);
  const rightWindow = new THREE.Mesh(windowGeo, windowMat);
  rightWindow.position.set(0.75, 1.15, -1.12);
  group.add(body, roof, door, leftWindow, rightWindow);
  group.position.set(x, groundHeight(x, z) + 0.21, z);
  group.rotation.y = Math.atan2(x, z);
  scene.add(group);
  // 뒤에서 보기에서 시야를 가릴 때 비쳐 보이게 하려고 재질을 돌려준다 (집마다 따로 만든 재질)
  return { group, mats: [body.material, roof.material, door.material, windowMat] };
}

function buildFountain(scene) {
  const group = new THREE.Group();
  const basin = new THREE.Mesh(new THREE.CylinderGeometry(1.6, 1.8, 0.5, 20), mat(0xcfc8b8, { roughness: 0.8 }));
  basin.position.y = 0.45;
  basin.castShadow = true;
  basin.receiveShadow = true;
  const waterMat = mat(0x5bc7f0, {
    roughness: 0.2,
    transparent: true,
    opacity: 0.85,
    emissive: new THREE.Color(0x1b7fb3),
    emissiveIntensity: 0.25,
  });
  const water = new THREE.Mesh(new THREE.CylinderGeometry(1.35, 1.35, 0.12, 20), waterMat);
  water.position.y = 0.66;
  const column = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.24, 0.9, 12), mat(0xbfb7a4, { roughness: 0.8 }));
  column.position.y = 1.1;
  column.castShadow = true;
  const orb = new THREE.Mesh(new THREE.SphereGeometry(0.3, 16, 12), waterMat);
  orb.position.y = 1.68;
  group.add(basin, water, column, orb);
  group.position.y = 0.22;
  scene.add(group);
  // 뒤에서 보기에서 시야를 가릴 때 비쳐 보이게 하려고 재질을 돌려준다 (분수대만 쓰는 재질)
  return { orb, solid: [basin.material, column.material], water: waterMat };
}

function buildDecorations(scene) {
  const rand = mulberry32(20260704);
  const trees = [];
  const bushes = [];
  const rocks = [];
  const flowers = [];
  const scatter = (count, arr, spacing) => {
    let tries = 0;
    while (arr.length < count && tries < 4000) {
      tries += 1;
      const x = (rand() * 2 - 1) * (HALF - 4);
      const z = (rand() * 2 - 1) * (HALF - 4);
      if (isDecorBlocked(x, z)) continue;
      if (arr.some((p) => Math.hypot(p[0] - x, p[1] - z) < spacing)) continue;
      arr.push([x, z, rand()]);
    }
  };
  scatter(110, trees, 3);
  scatter(55, bushes, 2.4);
  scatter(34, rocks, 3);
  scatter(180, flowers, 1.4);

  const matrix = new THREE.Matrix4();
  const quat = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  const pos = new THREE.Vector3();
  const color = new THREE.Color();

  const pairXZ = ([x, z]) => [x, z];
  const spotXZ = (spot) => [spot.x, spot.z];
  const chunked = (options) => addInstancedByChunk(scene, { size: DECOR_CHUNK, ...options });

  const leafShades = [0x4fae68, 0x5cbd74, 0x3f9e5c, 0x6ac97f];
  // 나무마다 줄기·잎이 [묶음, 몇 번째]인지 — 뒤에서 보기에서 시야를 가리는 나무를 잠깐 줄일 때 쓴다
  const treeRefs = trees.map(() => ({ trunk: null, leaf: null }));
  chunked({
    geometry: new THREE.CylinderGeometry(0.16, 0.22, 1.3, 7),
    material: mat(0x8b6138, { roughness: 0.9 }),
    items: trees,
    xz: pairXZ,
    cast: true,
    place: (mesh, i, [x, z, r], index) => {
      const s = 0.8 + r * 0.6;
      matrix.compose(pos.set(x, groundHeight(x, z) + 0.65 * s, z), quat, scale.set(s, s, s));
      mesh.setMatrixAt(i, matrix);
      treeRefs[index].trunk = [mesh, i];
    },
  });
  chunked({
    geometry: new THREE.SphereGeometry(0.7, 14, 11),
    material: mat(0xffffff, { roughness: 0.82 }),
    items: trees,
    xz: pairXZ,
    cast: true,
    place: (mesh, i, [x, z, r], index) => {
      const s = 0.8 + r * 0.6;
      matrix.compose(pos.set(x, groundHeight(x, z) + 1.72 * s, z), quat, scale.set(s, s * 0.94, s));
      mesh.setMatrixAt(i, matrix);
      mesh.setColorAt(i, color.setHex(leafShades[index % leafShades.length]));
      treeRefs[index].leaf = [mesh, i];
    },
  });

  chunked({
    geometry: new THREE.SphereGeometry(0.5, 12, 9),
    material: mat(0xffffff, { roughness: 0.85 }),
    items: bushes,
    xz: pairXZ,
    cast: true,
    place: (mesh, i, [x, z, r], index) => {
      const s = 0.8 + r * 0.5;
      matrix.compose(pos.set(x, groundHeight(x, z) + 0.42 * s, z), quat, scale.set(1.25 * s, 0.72 * s, 1.25 * s));
      mesh.setMatrixAt(i, matrix);
      mesh.setColorAt(i, color.setHex(index % 2 ? 0x55b06b : 0x66c07a));
    },
  });

  chunked({
    geometry: new THREE.DodecahedronGeometry(0.42, 0),
    material: mat(0xffffff, { roughness: 0.9 }),
    items: rocks,
    xz: pairXZ,
    cast: true,
    place: (mesh, i, [x, z, r], index) => {
      const s = 0.7 + r * 0.7;
      matrix.compose(pos.set(x, groundHeight(x, z) + 0.32 * s, z), quat, scale.set(s, 0.78 * s, s));
      mesh.setMatrixAt(i, matrix);
      mesh.setColorAt(i, color.setHex(index % 2 ? 0x9aa3ad : 0xb2bac2));
    },
  });

  // 꽃: 홑꽃 + 꽃밭 클러스터 12곳, 3종(구슬꽃·데이지·튤립)
  const flowerSpots = [];
  flowers.forEach(([x, z, r]) => flowerSpots.push({ x, z, type: Math.floor(r * 3) % 3, v: r }));
  const clusterCenters = [];
  scatter(12, clusterCenters, 13);
  clusterCenters.forEach(([cx, cz, cr]) => {
    const count = 14 + Math.floor(cr * 9);
    const clusterType = Math.floor(cr * 3) % 3;
    for (let i = 0; i < count; i += 1) {
      const angle = rand() * Math.PI * 2;
      const radius = Math.sqrt(rand()) * 4.2;
      const x = cx + Math.cos(angle) * radius;
      const z = cz + Math.sin(angle) * radius;
      if (TERRAIN.pathSet.has(`${Math.round(x)},${Math.round(z)}`)) continue;
      if (POOLS.some((p) => Math.hypot(x - p.x, z - p.z) < p.r + 1.5)) continue;
      flowerSpots.push({ x, z, type: rand() < 0.75 ? clusterType : Math.floor(rand() * 3), v: rand() });
    }
  });

  // 광장 화단: 분수대를 두르는 꽃 테두리 (길목은 비움)
  for (let i = 0; i < 48; i += 1) {
    const angle = (i / 48) * Math.PI * 2;
    const radius = 5.4 + (i % 2) * 0.9;
    const x = Math.cos(angle) * radius;
    const z = Math.sin(angle) * radius;
    if (TERRAIN.pathSet.has(`${Math.round(x)},${Math.round(z)}`)) continue;
    flowerSpots.push({ x, z, type: i % 3, v: (i * 0.137) % 1 });
  }

  const byFlowerType = [[], [], []];
  flowerSpots.forEach((spot) => byFlowerType[spot.type].push(spot));

  chunked({
    geometry: new THREE.CylinderGeometry(0.025, 0.025, 0.28, 6),
    material: mat(0x3d9b5d),
    items: flowerSpots,
    xz: spotXZ,
    place: (mesh, i, spot) => {
      matrix.compose(pos.set(spot.x, groundHeight(spot.x, spot.z) + 0.48, spot.z), quat, scale.set(1, 1, 1));
      mesh.setMatrixAt(i, matrix);
    },
  });

  // 구슬꽃
  const orbShades = [0xff8fab, 0xffd166, 0x8b5cf6, 0x7dd3fc, 0xfb923c];
  chunked({
    geometry: new THREE.SphereGeometry(0.105, 10, 8),
    material: mat(0xffffff, { roughness: 0.5 }),
    items: byFlowerType[0],
    xz: spotXZ,
    cast: true,
    place: (mesh, i, spot) => {
      matrix.compose(pos.set(spot.x, groundHeight(spot.x, spot.z) + 0.66, spot.z), quat, scale.set(1, 1, 1));
      mesh.setMatrixAt(i, matrix);
      mesh.setColorAt(i, color.setHex(orbShades[Math.floor(spot.v * orbShades.length) % orbShades.length]));
    },
  });

  // 데이지 (납작한 꽃판 + 노란 중심)
  const daisyShades = [0xffffff, 0xffe4ef, 0xfdf3c8];
  chunked({
    geometry: new THREE.SphereGeometry(0.13, 10, 8),
    material: mat(0xffffff, { roughness: 0.55 }),
    items: byFlowerType[1],
    xz: spotXZ,
    place: (mesh, i, spot) => {
      matrix.compose(pos.set(spot.x, groundHeight(spot.x, spot.z) + 0.63, spot.z), quat, scale.set(1, 0.32, 1));
      mesh.setMatrixAt(i, matrix);
      mesh.setColorAt(i, color.setHex(daisyShades[Math.floor(spot.v * daisyShades.length) % daisyShades.length]));
    },
  });
  chunked({
    geometry: new THREE.SphereGeometry(0.05, 8, 6),
    material: mat(0xffd166, { roughness: 0.5 }),
    items: byFlowerType[1],
    xz: spotXZ,
    place: (mesh, i, spot) => {
      matrix.compose(pos.set(spot.x, groundHeight(spot.x, spot.z) + 0.68, spot.z), quat, scale.set(1, 1, 1));
      mesh.setMatrixAt(i, matrix);
    },
  });

  // 튤립 (달걀형 꽃봉오리)
  const tulipShades = [0xef4444, 0xf472b6, 0xa855f7, 0xfb923c, 0xfacc15];
  chunked({
    geometry: new THREE.SphereGeometry(0.1, 10, 8),
    material: mat(0xffffff, { roughness: 0.45 }),
    items: byFlowerType[2],
    xz: spotXZ,
    cast: true,
    place: (mesh, i, spot) => {
      matrix.compose(pos.set(spot.x, groundHeight(spot.x, spot.z) + 0.68, spot.z), quat, scale.set(0.8, 1.3, 0.8));
      mesh.setMatrixAt(i, matrix);
      mesh.setColorAt(i, color.setHex(tulipShades[Math.floor(spot.v * tulipShades.length) % tulipShades.length]));
    },
  });

  // 순환로 바깥 가로등 (내측·외측)
  const lanternSpots = [];
  [[26.4, 12], [48.4, 16]].forEach(([radius, count]) => {
    for (let i = 0; i < count; i += 1) {
      const angle = (i / count) * Math.PI * 2 + Math.PI / count;
      lanternSpots.push([Math.cos(angle) * radius, Math.sin(angle) * radius]);
    }
  });
  for (const [x, z] of lanternSpots) {
    if (isDecorBlocked(x, z)) continue;
    const lantern = new THREE.Group();
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.09, 1.5, 8), mat(0x5b4a3a, { roughness: 0.85 }));
    pole.position.y = 0.75;
    pole.castShadow = true;
    const lamp = new THREE.Mesh(
      new THREE.SphereGeometry(0.17, 12, 10),
      mat(0xffe9a8, { emissive: new THREE.Color(0xffd166), emissiveIntensity: 1.1, roughness: 0.3 })
    );
    lamp.position.y = 1.55;
    lantern.add(pole, lamp);
    lantern.position.set(x, groundHeight(x, z) + 0.2, z);
    scene.add(lantern);
  }

  const houses = HOUSES.map(([x, z, bodyColor]) => buildHouse(scene, x, z, bodyColor));
  const fountain = buildFountain(scene);
  return { orb: fountain.orb, fountain, trees, treeRefs, houses };
}

function disposeScene(scene, renderer) {
  const geometries = new Set();
  const materials = new Set();
  scene.traverse((obj) => {
    if (obj.geometry) geometries.add(obj.geometry);
    if (obj.material) {
      (Array.isArray(obj.material) ? obj.material : [obj.material]).forEach((m) => materials.add(m));
    }
  });
  geometries.forEach((g) => g.dispose());
  materials.forEach((m) => m.dispose());
  renderer.dispose();
}

// 걷기 애니메이션: 팔다리 스윙 + 몸통 통통 튀는 바운스
function applyWalkPose(parts, t, moving) {
  const swing = moving ? Math.sin(t * 11) * 0.65 : 0;
  parts.leftArm.rotation.x = swing;
  parts.rightArm.rotation.x = -swing;
  parts.leftLeg.rotation.x = -swing * 0.9;
  parts.rightLeg.rotation.x = swing * 0.9;
  if (!moving) {
    const breathe = 1 + Math.sin(t * 2.4) * 0.012;
    parts.body.scale.set(1, breathe, 1);
    parts.leftArm.rotation.z = 0.06 + Math.sin(t * 2.4) * 0.02;
    parts.rightArm.rotation.z = -0.06 - Math.sin(t * 2.4) * 0.02;
  } else {
    parts.body.scale.set(1, 1, 1);
    parts.leftArm.rotation.z = 0.04;
    parts.rightArm.rotation.z = -0.04;
  }
}

export default function GameWorld({
  playerRef,
  inputRef,
  fogsRef,
  treasuresRef,
  foundEggsRef,
  lostRef,
  carryingRef,
  villainsRef,
  boostUntilRef,
  runningRef,
  solved,
  discovered,
  progress,
  peers,
  projectiles,
  onSync,
  onBlocked,
  view = "top", // "top" = 위에서 보기(예전 그대로) · "third" = 뒤에서 보기(3인칭)
}) {
  const mountRef = useRef(null);
  const sceneRef = useRef(null);
  const questRefs = useRef(new globalThis.Map());
  const peerRefs = useRef(new globalThis.Map());
  const fogRefs = useRef(new globalThis.Map());
  const treasureRefs = useRef(new globalThis.Map());
  const projectileRefs = useRef(new globalThis.Map());
  const onSyncRef = useRef(onSync);
  const onBlockedRef = useRef(onBlocked);
  const discoveredRef = useRef(discovered);
  const progressRef = useRef(progress);
  const solvedRef = useRef(solved);

  onSyncRef.current = onSync;
  onBlockedRef.current = onBlocked;
  discoveredRef.current = discovered;
  progressRef.current = progress;
  solvedRef.current = solved;

  useEffect(() => {
    if (!mountRef.current) return undefined;

    const mount = mountRef.current;
    const scene = new THREE.Scene();
    // 초반에는 안개가 짙고, 미션이 풀릴수록 걷힌다 (rAF에서 progress 따라 보간)
    const view3 = view === "third";
    const skyStart = view3 ? 0x15173a : 0xbfd6e4; // 3인칭: 어두운 안개에서 시작
    scene.background = new THREE.Color(skyStart);
    scene.fog = new THREE.Fog(skyStart, 24, 60);
    const skyFrom = new THREE.Color(skyStart);
    const skyTo = new THREE.Color(0xcdeeff);
    const skyNow = new THREE.Color();
    // [맛보기] 어두운 안개(밤) → 걷히기 시작(짙은 보라) → 새벽 안개(살구) → 맑은 낮
    const SKY_STOPS = [
      [0, new THREE.Color(0x15173a)],
      [0.3, new THREE.Color(0x3d3a70)],
      [0.58, new THREE.Color(0xe7a98f)],
      [1, new THREE.Color(0xcdeeff)],
    ];
    const skyAt = (p, out) => {
      for (let i = 1; i < SKY_STOPS.length; i += 1) {
        if (p <= SKY_STOPS[i][0] || i === SKY_STOPS.length - 1) {
          const [a, ca] = SKY_STOPS[i - 1];
          const [b, cb] = SKY_STOPS[i];
          return out.copy(ca).lerp(cb, clamp((p - a) / (b - a), 0, 1));
        }
      }
      return out;
    };
    const smooth = (a, b, x) => {
      const k = clamp((x - a) / (b - a), 0, 1);
      return k * k * (3 - 2 * k);
    };

    const aspect = mount.clientWidth / mount.clientHeight || 1;
    // ?zoom=2 처럼 붙이면 확대 (수업 시연·검증용)
    const params = new URLSearchParams(window.location.search);
    const zoom = Math.max(0.5, Math.min(4, parseFloat(params.get("zoom")) || 1));
    const cameraSize = 18.5 / zoom;
    // 3인칭(view="third"): 캐릭터 뒤에서 따라가는 시점 (캐릭터가 화면 높이의 1/3쯤)
    // 아래 주소 값들은 3인칭에서만 듣는 미리 보기용이다.
    //         ?trust=0~1 : 「신뢰의 빛」 단계를 미리 보기 (없으면 실제 진행도)
    //         ?demo=lift : 신뢰가 한 칸씩 오르며 안개가 걷히는 모습을 저절로 보여 줌 (L 키 = 한 칸 올리기, K 키 = 내리기)
    //         ?lit=N     : 앞의 N곳을 「도운 곳」으로 보고 등불을 켜 봄 (등불 모습만 미리 보기)
    const trustParam = parseFloat(params.get("trust"));
    const demoLift = view3 && params.get("demo") === "lift";
    const litParam = view3 ? parseInt(params.get("lit"), 10) || 0 : 0;
    let trustOverride = demoLift ? 0 : Number.isFinite(trustParam) ? trustParam : null;
    const trustNow = () => clamp(trustOverride != null ? trustOverride : progressRef.current || 0, 0, 1);
    let demoClock = 0;
    // 3인칭 구도: 화면 배치마다 머리·발·지평선이 화면 높이의 어디쯤 올지 먼저 정하고,
    // 거기서 카메라 거리·높이·기울기를 거꾸로 셈한다. 아래 가운데에 쌓이는 미션 배너·들고 있는 물건·
    // 알림(위에서 보기 기준으로 자리 잡은 것들)이 크게 보이는 캐릭터를 덮지 않게 하려는 것이다.
    const V3 = { dist: 5.6, height: 2.9, fov: 50, mid: 0, turn: 1.7 };
    const frameV3 = (w, h) => {
      const portrait = h > w && w <= 860; // 휴대폰·태블릿 세로: 위 패널과 아래 조작 단추 사이가 좁다
      const low = !portrait && h < 500; // 휴대폰 가로
      // 머리·발·지평선이 올 자리(화면 높이에 대한 비율). 휴대폰은 위 패널(약 200px)·알림(가로 화면 위 52~91px)과
      // 아래 「들고 있는 물건」 줄 사이에 들어가야 해서 픽셀로 한 번 더 막는다.
      const f = portrait
        ? { head: w <= 520 ? Math.max(0.3, 214 / h) : 0.3, feet: Math.min(0.54, (h - 260) / h), hor: 0.14, fov: 64 }
        : low
          ? { head: Math.max(0.25, 104 / h), feet: Math.min(0.6, (h - 154) / h), hor: 0.12, fov: 50 }
          : { head: 0.28, feet: 0.68, hor: 0.2, fov: 50 };
      f.feet = Math.max(f.feet, f.head + 0.15); // 아주 낮은 화면에서도 캐릭터가 점처럼 작아지지 않게
      f.hor = Math.min(f.hor, f.head - 0.1);
      const T = Math.tan((f.fov * Math.PI) / 360);
      const below = (frac) => Math.atan((frac - 0.5) * 2 * T); // 화면 높이 비율 → 시선 축에서 아래로 몇 라디안
      const pitch = -below(f.hor);
      const feetT = Math.tan(pitch + below(f.feet)); // = 카메라 높이 / 거리
      const headT = Math.tan(pitch + below(f.head)); // = (카메라 높이 - 키) / 거리
      const dist = 2.05 / (feetT - headT);
      const height = dist * feetT;
      V3.fov = f.fov;
      V3.dist = dist / zoom;
      V3.height = 1 + (height - 1) / zoom;
      V3.mid = Math.atan2(height - 1, dist) - pitch; // 몸 한가운데(높이 1)가 시선 축에서 아래로 떨어진 각
    };
    frameV3(mount.clientWidth || 1280, mount.clientHeight || 720);
    let camYaw = (playerRef.current?.dir ?? 0) + 0.35;
    let camLift = 0; // 화면을 위아래로 끌어 올려다보기(-)·내려다보기(+)
    const camera = view3
      ? new THREE.PerspectiveCamera(V3.fov, aspect, 0.1, 180)
      : new THREE.OrthographicCamera(
          (-cameraSize * aspect) / 2,
          (cameraSize * aspect) / 2,
          cameraSize / 2,
          -cameraSize / 2,
          0.1,
          400
        );
    camera.position.set(7.8, 8.4, 7.8);
    if (view3) {
      const at = (params.get("at") || "").split(",").map(Number);
      if (import.meta.env.DEV && at.length === 2 && at.every(Number.isFinite)) { playerRef.current.x = at[0]; playerRef.current.z = at[1]; }
      const yaw = parseFloat(params.get("yaw"));
      if (Number.isFinite(yaw)) camYaw = yaw;
      const pl = playerRef.current;
      camera.position.set(pl.x + Math.sin(camYaw) * V3.dist, V3.height, pl.z + Math.cos(camYaw) * V3.dist);
    }
    // 저사양·발열 완화: 코어 수가 적거나 좁은 화면이면 저사양으로 판단
    const lowPower =
      (navigator.hardwareConcurrency && navigator.hardwareConcurrency <= 4) ||
      Math.min(window.screen?.width || 9999, window.screen?.height || 9999) <= 480;
    // 태블릿·폰(터치 기기)은 코어가 많아도 발열이 심함 → 30fps·픽셀비율 하향으로 부하 절반
    const touchDevice = window.matchMedia?.("(pointer: coarse)")?.matches || false;
    const pixelCap = lowPower ? 1.1 : touchDevice ? 1.25 : 1.4;
    const renderer = new THREE.WebGLRenderer({
      antialias: !lowPower,
      alpha: false,
      powerPreference: "low-power",
    });
    renderer.setSize(mount.clientWidth, mount.clientHeight);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, pixelCap));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    // 발열 완화(폰·태블릿): 그림자맵을 매 프레임 다시 그리지 않고 3프레임에 1번만 갱신
    // (씬 대부분이 정적이라 시각 차이는 거의 없고 GPU 부하가 크게 줄어든다)
    const shadowEvery = lowPower || touchDevice ? 3 : 1;
    if (shadowEvery > 1) {
      renderer.shadowMap.autoUpdate = false;
      renderer.shadowMap.needsUpdate = true; // 첫 프레임 그림자 보장
    }
    let shadowTick = 0;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.12;
    mount.appendChild(renderer.domElement);

    const hemi = new THREE.HemisphereLight(0xffffff, 0x6c7a5c, 2.4);
    scene.add(hemi);
    const sun = new THREE.DirectionalLight(0xfff3df, 3.4);
    sun.position.set(8, 14, 9);
    sun.castShadow = true;
    sun.shadow.mapSize.set(lowPower || touchDevice ? 1024 : 1536, lowPower || touchDevice ? 1024 : 1536);
    sun.shadow.camera.left = -24;
    sun.shadow.camera.right = 24;
    sun.shadow.camera.top = 24;
    sun.shadow.camera.bottom = -24;
    scene.add(sun);
    scene.add(sun.target);
    const rim = new THREE.DirectionalLight(0x88c7ff, 1.3);
    rim.position.set(-8, 6, -8);
    scene.add(rim);
    // [맛보기] 신뢰 단계 q(0~1)에 맞춘 빛·안개·하늘. push 는 「걷히는 순간」 안개를 잠깐 더 밀어내는 정도(0~1)
    const V3C = {
      hemiSkyA: new THREE.Color(0x7f8fd6), hemiSkyB: new THREE.Color(0xffffff),
      hemiGndA: new THREE.Color(0x1e2238), hemiGndB: new THREE.Color(0x6c7a5c),
      sunA: new THREE.Color(0xffb27a), sunB: new THREE.Color(0xfff3df),
      mistTint: new THREE.Color(0x9a90d8), tmp: new THREE.Color(),
    };
    const applyV3Look = (q, push) => {
      hemi.intensity = 0.16 + 1.66 * q;
      hemi.color.copy(V3C.hemiSkyA).lerp(V3C.hemiSkyB, q);
      hemi.groundColor.copy(V3C.hemiGndA).lerp(V3C.hemiGndB, q);
      sun.intensity = 2.6 * smooth(0.12, 1, q);
      sun.color.copy(V3C.sunA).lerp(V3C.sunB, smooth(0.45, 1, q));
      rim.intensity = 0.3 + 1.0 * q;
      scene.fog.near = (4 + 35 * q) * (1 + 0.5 * push);
      scene.fog.far = (19 + 101 * q) * (1 + 0.28 * push);
      skyAt(q, skyNow);
      scene.fog.color.copy(skyNow);
      scene.background.copy(skyNow);
    };
    let pShown = trustNow(); // 화면에 보이는 단계 (실제 단계를 부드럽게 따라간다)
    let liftFrom = pShown;
    let liftT = -1; // 걷히는 물결 진행(0~1), -1 = 없음
    let liftX = 0;
    let liftZ = 0;
    if (view3) applyV3Look(pShown, 0); // 첫 장면부터 그 단계의 밝기로 시작한다

    const ground = buildTerrain(scene);
    let sceneAlive = true;
    let groundTexture = null;
    applyGroundTexture(ground.topMaterial, ground.topMeshes, {
      anisotropy: lowPower ? 1 : Math.min(4, renderer.capabilities.getMaxAnisotropy()),
      alive: () => sceneAlive,
      onReady: (tex) => {
        groundTexture = tex;
      },
    });
    const decor = buildDecorations(scene);
    const fountainOrb = decor.orb;

    // 3인칭 전용: 가까이서 보면 어색한 「나무·집 통과」를 막고, 카메라와 캐릭터 사이를 가리는 것을 피한다
    const solids = []; // 나무 줄기 { x, z, r }
    const canopies = []; // 나무 { x, y, z, r(잎 반지름+여유), index, sc, gh, top, k(지금 크기 0~1), want }
    const houseBoxes = []; // 집 { x, z, cos, sin, top, k(지금 또렷함 0~1), want, ref }
    const HOUSE_HX = 1.3;
    const HOUSE_HZ = 1.1;
    const BODY_R = 0.32;
    if (view3) {
      const keep = [
        ...treasureSeeds.map((it) => [it.x, it.z]),
        ...easterEggs.map((it) => [it.x, it.z]),
        ...lostItems.map((it) => [it.x, it.z]),
      ];
      decor.trees.forEach(([x, z, r], index) => {
        const sc = 0.8 + r * 0.6;
        const gh = groundHeight(x, z);
        canopies.push({ x, y: gh + 1.72 * sc, z, r: 0.7 * sc + 0.25, index, sc, gh, top: gh + 2.42 * sc, k: 1, want: 1 });
        // 주울 것이 바로 곁에 있는 나무는 막지 않는다 (못 줍는 일이 없게)
        if (!keep.some(([kx, kz]) => Math.hypot(kx - x, kz - z) < 1.4)) solids.push({ x, z, r: 0.2 * sc + BODY_R });
      });
      HOUSES.forEach(([x, z], index) => {
        const rot = Math.atan2(x, z);
        houseBoxes.push({ x, z, cos: Math.cos(rot), sin: Math.sin(rot), top: groundHeight(x, z) + 2.9, k: 1, want: 1, ref: decor.houses[index] });
      });
    }
    const solidOut = { x: 0, z: 0 };
    // 가려는 자리가 줄기·집 안이면 가장 가까운 바깥으로 밀어낸다 → 벽을 따라 미끄러지듯 걷는다
    const resolveSolids = (x, z) => {
      let rx = x;
      let rz = z;
      for (let i = 0; i < solids.length; i += 1) {
        const o = solids[i];
        const dx = rx - o.x;
        const dz = rz - o.z;
        if (Math.abs(dx) > o.r || Math.abs(dz) > o.r) continue;
        const d = Math.hypot(dx, dz);
        if (d >= o.r) continue;
        if (d < 0.001) rx = o.x + o.r;
        else {
          rx = o.x + (dx / d) * o.r;
          rz = o.z + (dz / d) * o.r;
        }
      }
      const hx = HOUSE_HX + BODY_R;
      const hz = HOUSE_HZ + BODY_R;
      for (let i = 0; i < houseBoxes.length; i += 1) {
        const h = houseBoxes[i];
        const dx = rx - h.x;
        const dz = rz - h.z;
        if (Math.abs(dx) > 2.4 || Math.abs(dz) > 2.4) continue;
        const lx = dx * h.cos - dz * h.sin; // 집 기준 좌표
        const lz = dx * h.sin + dz * h.cos;
        const ox = hx - Math.abs(lx);
        const oz = hz - Math.abs(lz);
        if (ox <= 0 || oz <= 0) continue;
        let nx = lx;
        let nz = lz;
        if (ox < oz) nx = (lx < 0 ? -1 : 1) * hx;
        else nz = (lz < 0 ? -1 : 1) * hz;
        rx = h.x + nx * h.cos + nz * h.sin;
        rz = h.z - nx * h.sin + nz * h.cos;
      }
      solidOut.x = rx;
      solidOut.z = rz;
      return solidOut;
    };
    // 카메라와 캐릭터 사이를 가리는 나무는 땅으로 쏙 줄였다가 비켜나면 다시 자라고, 집은 비쳐 보이게 했다가 되돌린다.
    // (카메라를 그 앞까지 당기면 줄기·벽이 화면을 막고 캐릭터가 화면을 꽉 채워 답답했다.
    //  집은 지나갈 수 없는 곳이라 아주 감추지 않고 윤곽을 남긴다.)
    const NEAR_CAM = 2.3; // 카메라에서 이만큼(+제 반지름) 안쪽에 선 것은 화면을 크게 덮는다
    const fountainFade = { k: 1, want: 1 }; // 광장 분수대 { k(지금 또렷함 0~1), want }
    const hideM = new THREE.Matrix4();
    const hideP = new THREE.Vector3();
    const hideQ = new THREE.Quaternion();
    const hideS = new THREE.Vector3();
    // 선분(집 기준 좌표, 0~1)이 네모 안을 지나는 구간의 시작을 돌려준다. 안 지나면 -1.
    const segBox = (lpx, lpz, ldx, ldz, hx, hz) => {
      let t0 = 0;
      let t1 = 1;
      for (let axis = 0; axis < 2; axis += 1) {
        const lp = axis ? lpz : lpx;
        const ld = axis ? ldz : ldx;
        const half = axis ? hz : hx;
        if (Math.abs(ld) < 1e-6) {
          if (Math.abs(lp) > half) return -1;
          continue;
        }
        let a = (-half - lp) / ld;
        let b = (half - lp) / ld;
        if (a > b) [a, b] = [b, a];
        if (a > t0) t0 = a;
        if (b < t1) t1 = b;
        if (t0 > t1) return -1;
      }
      return t1 > 0.045 ? t0 : -1; // 캐릭터 발치만 스치는 것은 가리는 게 아니다
    };
    const hideBlockers = (px, pz, cx, cy, cz) => {
      const dx = cx - px;
      const dz = cz - pz;
      const len2 = dx * dx + dz * dz || 1;
      for (let i = 0; i < houseBoxes.length; i += 1) {
        const h = houseBoxes[i];
        const ox = px - h.x;
        const oz = pz - h.z;
        let want = 1;
        if (Math.abs(ox) < 12 && Math.abs(oz) < 12) {
          const pad = h.want < 1 ? 0.45 : 0.25; // 한번 비친 집은 조금 더 비켜나야 되돌아온다
          const t = segBox(
            ox * h.cos - oz * h.sin,
            ox * h.sin + oz * h.cos,
            (dx * h.cos - dz * h.sin) * 1.12,
            (dx * h.sin + dz * h.cos) * 1.12,
            HOUSE_HX + pad,
            HOUSE_HZ + pad
          );
          if (t >= 0 && 1.2 + (cy - 1.2) * t * 1.12 < h.top) want = 0;
          else if (Math.hypot(cx - h.x, cz - h.z) < 1.7 + NEAR_CAM + (h.want < 1 ? 0.4 : 0)) want = 0; // 카메라 코앞의 집
        }
        h.want = want;
        if (h.k === want) continue;
        h.k += (want - h.k) * 0.25;
        if (Math.abs(h.k - want) < 0.02) h.k = want;
        const see = h.k < 1;
        for (let m = 0; m < h.ref.mats.length; m += 1) {
          const material = h.ref.mats[m];
          if (material.transparent !== see) {
            material.transparent = see;
            material.depthWrite = !see;
            material.needsUpdate = true;
          }
          material.opacity = 0.14 + 0.86 * h.k;
        }
      }
      // 광장 한가운데 분수대(0, 0): 캐릭터는 2.1 안쪽으로 못 들어가지만 카메라는 그 위·뒤에 설 수 있다.
      // 그러면 수반이 화면 아래를, 기둥·물구슬이 캐릭터를 덮는다 → 집처럼 비쳐 보이게 했다가 되돌린다.
      {
        const fo = fountainFade;
        let want = 1;
        if (Math.abs(px) < 12 && Math.abs(pz) < 12) {
          const slack = fo.want < 1 ? 0.35 : 0; // 한번 비친 분수대는 조금 더 비켜나야 되돌아온다
          if (Math.hypot(cx, cz) < 2.8 + slack) want = 0; // 카메라가 수반 위·코앞
          else {
            const u = -(px * dx + pz * dz) / len2; // 분수대 한가운데를 캐릭터(0)→카메라(1) 선에 내린 자리
            if (u > 0.04) {
              const uc = Math.min(u, 1.12);
              const d = Math.hypot(px + dx * uc, pz + dz * uc);
              // 기둥·물구슬(꼭대기 2.3): 발을 보는 시선(캐릭터 발 0 → 카메라 cy)이 그보다 낮게 지나면 몸을 가린다
              if (d < 0.75 + slack && cy * uc < 2.35 + slack) want = 0;
              else {
                // 수반(반지름 1.8, 윗면 0.92): 캐릭터 쪽 가장자리에서 발을 보는 시선이 낮으면 다리를 덮는다
                const R = 2.15 + slack;
                if (d < R) {
                  const len = Math.sqrt(len2);
                  const near = Math.max(0, uc * len - Math.sqrt(R * R - d * d));
                  if ((cy * near) / len < 0.6 + slack * 0.5) want = 0;
                }
              }
            }
          }
        }
        fo.want = want;
        if (fo.k !== want) {
          fo.k += (want - fo.k) * 0.25;
          if (Math.abs(fo.k - want) < 0.02) fo.k = want;
          const see = fo.k < 1;
          const alpha = 0.14 + 0.86 * fo.k;
          const { solid, water } = decor.fountain;
          for (let m = 0; m < solid.length; m += 1) {
            const material = solid[m];
            if (material.transparent !== see) {
              material.transparent = see;
              material.depthWrite = !see;
              material.needsUpdate = true;
            }
            material.opacity = alpha;
          }
          water.depthWrite = !see; // 물은 본디 비치는 재질(0.85)
          water.opacity = 0.85 * alpha;
        }
      }
      for (let i = 0; i < canopies.length; i += 1) {
        const o = canopies[i];
        const ox = o.x - px;
        const oz = o.z - pz;
        let want = 1;
        if (Math.abs(ox) < 12 && Math.abs(oz) < 12) {
          const u = (ox * dx + oz * dz) / len2; // 0 = 캐릭터, 1 = 카메라
          if (u > 0.04) {
            const uc = Math.min(u, 1.12); // 카메라 바로 뒤에 붙은 나무까지
            const d = Math.hypot(px + dx * uc - o.x, pz + dz * uc - o.z);
            const lineY = 1.2 + (cy - 1.2) * uc;
            // 한번 줄인 나무는 조금 더 비켜나야 다시 자란다 (경계에서 깜빡이지 않게)
            const slack = o.want < 1 ? 0.3 : 0;
            if (d < o.r + slack && lineY < o.top + 0.3) want = 0;
            // 카메라 코앞(옆으로 비껴 있어도)에 선 나무는 화면 한쪽을 통째로 덮으므로 함께 줄인다
            else if (u < 1.12 && Math.hypot(cx - o.x, cz - o.z) < o.r + NEAR_CAM + slack) want = 0;
          }
        }
        o.want = want;
        if (o.k === want) continue;
        o.k += (want - o.k) * 0.28;
        if (Math.abs(o.k - want) < 0.02) o.k = want;
        const sc = o.sc * Math.max(o.k, 0.0001);
        const ref = decor.treeRefs[o.index];
        hideM.compose(hideP.set(o.x, o.gh + 0.65 * sc, o.z), hideQ, hideS.set(sc, sc, sc));
        ref.trunk[0].setMatrixAt(ref.trunk[1], hideM);
        ref.trunk[0].instanceMatrix.needsUpdate = true;
        hideM.compose(hideP.set(o.x, o.gh + 1.72 * sc, o.z), hideQ, hideS.set(sc, sc * 0.94, sc));
        ref.leaf[0].setMatrixAt(ref.leaf[1], hideM);
        ref.leaf[0].instanceMatrix.needsUpdate = true;
      }
      // 깨지 않은 빛장벽: 쏘아야 하는 것이라 감추지 않고 비쳐 보이게만 한다 (투명도는 빛장벽 움직임 쪽에서 see 를 읽어 정한다)
      const fogList = fogsRef.current;
      for (let i = 0; i < fogList.length; i += 1) {
        const f = fogList[i];
        const entry = fogRefs.current.get(f.id);
        if (!entry) continue;
        let want = 1;
        const ox = f.x - px;
        const oz = f.z - pz;
        if (!f.cleared && Math.abs(ox) < 12 && Math.abs(oz) < 12) {
          const u = (ox * dx + oz * dz) / len2;
          if (u > 0.04) {
            const uc = Math.min(u, 1.12);
            const d = Math.hypot(px + dx * uc - f.x, pz + dz * uc - f.z);
            const base = entry.baseScale || 1;
            const slack = entry.seeWant < 1 ? 0.3 : 0;
            if (d < 1.1 * base + slack && 1.2 + (cy - 1.2) * uc < 2.3 * base + 0.6) want = 0;
            else if (u < 1.12 && Math.hypot(cx - f.x, cz - f.z) < 1.1 * base + NEAR_CAM + slack) want = 0; // 카메라 코앞
          }
        }
        entry.seeWant = want;
        const see = entry.see ?? 1;
        entry.see = Math.abs(want - see) < 0.02 ? want : see + (want - see) * 0.25;
      }
      // 미션 친구: 사이에 끼었거나 카메라에 바짝 붙었으면 잠깐 감춘다 (캐릭터 곁·앞에 선 친구는 그대로 보인다)
      questRefs.current.forEach((ref) => {
        const qx = ref.pos[0];
        const qz = ref.pos[1];
        let hide = Math.hypot(qx - cx, qz - cz) < (ref.group.visible ? 2.6 : 2.9);
        if (!hide && Math.abs(qx - px) < 12 && Math.abs(qz - pz) < 12) {
          const u = ((qx - px) * dx + (qz - pz) * dz) / len2;
          if (u > 0.08 && u < 1.1) hide = Math.hypot(px + dx * u - qx, pz + dz * u - qz) < (ref.group.visible ? 0.75 : 1);
        }
        ref.group.visible = !hide;
      });
    };

    const playerChar = createCharacterModel({ color: 0xffcf5a, hair: 0x25314d, player: true, rich: view3 });
    scene.add(playerChar.group);
    let trustLight = null;
    let lantern = null;
    let trustGlow = null;
    let mistTex = null;
    let glowTex = null;
    let ringTex = null;
    if (view3) {
      mistTex = makeMistTexture();
      glowTex = makeGlowTexture(false);
      ringTex = makeGlowTexture(true);
      trustLight = new THREE.PointLight(0xffd9a0, 0, 12, 1.4);
      trustLight.position.set(0.5, 2.85, 0.85); // 등불 쪽(오른쪽 어깨 위·조금 뒤) — 카메라가 보는 등도 밝힌다
      playerChar.group.add(trustLight);
      lantern = createTrustLantern(glowTex);
      lantern.group.position.set(0.25, 0.86, 0.36);
      lantern.group.rotation.z = -0.1;
      playerChar.group.add(lantern.group);
      trustGlow = new THREE.Mesh(
        new THREE.PlaneGeometry(2, 2),
        new THREE.MeshBasicMaterial({ color: 0xffe2a8, transparent: true, opacity: 0.22, depthWrite: false, blending: THREE.AdditiveBlending, fog: false })
      );
      trustGlow.material.map = glowTex;
      trustGlow.rotation.x = -Math.PI / 2;
      trustGlow.position.y = 0.06;
      scene.add(trustGlow);
    }
    // [맛보기] 어두운 안개를 「눈에 보이는 것」으로: 빛의 가장자리에 떠다니는 안개 뭉치,
    // 신뢰가 오르는 순간 퍼지는 빛 물결, 안개 너머로 떠오르는 해, 도운 곳에 켜지는 등불
    const mist = [];
    let liftRing = null;
    let sunGlow = null;
    if (view3) {
      const mistRand = mulberry32(909);
      const MIST_N = lowPower || touchDevice ? 9 : 16;
      for (let i = 0; i < MIST_N; i += 1) {
        const sprite = new THREE.Sprite(
          new THREE.SpriteMaterial({ map: mistTex, color: 0x4a4580, transparent: true, opacity: 0, depthWrite: false, fog: false })
        );
        scene.add(sprite);
        mist.push({
          sprite,
          a: (i / MIST_N) * Math.PI * 2 + mistRand() * 0.5,
          rk: 0.78 + mistRand() * 0.5,
          h: 1.9 + mistRand() * 2.4,
          s: 5.5 + mistRand() * 3.5,
          w: (0.02 + mistRand() * 0.04) * (mistRand() < 0.5 ? -1 : 1),
          ph: mistRand() * 6.28,
          op: 0.34 + mistRand() * 0.26,
        });
      }
      liftRing = new THREE.Mesh(
        new THREE.PlaneGeometry(2, 2),
        new THREE.MeshBasicMaterial({ map: ringTex, color: 0xffe9bd, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, fog: false })
      );
      liftRing.rotation.x = -Math.PI / 2;
      liftRing.visible = false;
      scene.add(liftRing);
      sunGlow = new THREE.Sprite(
        new THREE.SpriteMaterial({ map: glowTex, color: 0xffd3a0, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, fog: false })
      );
      scene.add(sunGlow);
    }

    questRefs.current.clear();
    quests.forEach((quest, questIndex) => {
      const group = new THREE.Group();
      group.position.set(quest.pos[0], 0.22, quest.pos[1]);
      const base = new THREE.Mesh(new THREE.CylinderGeometry(0.72, 0.82, 0.28, 24), mat(quest.colorNum, { roughness: 0.62 }));
      base.castShadow = true;
      const character = createCharacterModel({ color: quest.colorNum, hair: quest.hairNum, rich: view3 });
      character.group.visible = false;

      const gem = new THREE.Mesh(
        new THREE.OctahedronGeometry(0.28),
        mat(0xffffff, { emissive: new THREE.Color(quest.colorNum), emissiveIntensity: 0.7, roughness: 0.28 })
      );
      gem.position.y = 2.38;
      gem.visible = false;
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(0.88, 0.025, 10, 72),
        mat(quest.colorNum, { emissive: new THREE.Color(quest.colorNum), emissiveIntensity: 0.25 })
      );
      ring.rotation.x = Math.PI / 2;
      ring.position.y = 0.2;
      ring.visible = false;

      const cocoon = createMistCocoon();
      group.add(base, ring, character.group, gem, cocoon.group);
      // [맛보기] 도운 곳에는 따뜻한 등불이 켜져 어두운 안개 너머에서도 보인다
      let beacon = null;
      if (view3) {
        beacon = new THREE.Sprite(
          new THREE.SpriteMaterial({ map: glowTex, color: 0xffb45c, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, fog: false })
        );
        beacon.scale.set(8, 8, 1);
        beacon.position.y = 2.3;
        beacon.visible = false;
        group.add(beacon);
      }
      scene.add(group);
      questRefs.current.set(quest.id, { group, gem, ring, character, cocoon, beacon, beaconK: 0, pos: quest.pos, questIndex, reveal: 0, bloom: 0 });
    });

    // 미션을 해결하면 거점 둘레에 피어나는 꽃 (거점당 12송이, 전체 인스턴싱)
    const BLOOMS_PER_QUEST = 12;
    const bloomRand = mulberry32(4242);
    const solveFlowerData = [];
    quests.forEach((quest, questIndex) => {
      for (let i = 0; i < BLOOMS_PER_QUEST; i += 1) {
        const angle = bloomRand() * Math.PI * 2;
        const radius = 1.5 + bloomRand() * 1.3;
        solveFlowerData.push({
          questIndex,
          x: quest.pos[0] + Math.cos(angle) * radius,
          z: quest.pos[1] + Math.sin(angle) * radius,
          s: 0.7 + bloomRand() * 0.7,
          colorHex: [quest.colorNum, 0xff8fab, 0xffffff, 0xffd166][i % 4],
        });
      }
    });
    const solveBlooms = new THREE.InstancedMesh(
      new THREE.SphereGeometry(0.12, 10, 8),
      mat(0xffffff, { roughness: 0.5 }),
      solveFlowerData.length
    );
    {
      const m4 = new THREE.Matrix4();
      const col = new THREE.Color();
      const zeroScale = new THREE.Vector3(0.001, 0.001, 0.001);
      const q0 = new THREE.Quaternion();
      solveFlowerData.forEach((flower, i) => {
        m4.compose(new THREE.Vector3(flower.x, 0.5, flower.z), q0, zeroScale);
        solveBlooms.setMatrixAt(i, m4);
        solveBlooms.setColorAt(i, col.setHex(flower.colorHex));
      });
    }
    scene.add(solveBlooms);

    fogRefs.current.clear();
    fogSeeds.forEach((fog) => {
      const handle = createFogModel();
      handle.group.position.x = fog.x;
      handle.group.position.z = fog.z;
      // hp가 클수록 큰 수정 (hp1=1.0, hp2=1.3, hp3=1.6)
      const baseScale = 1 + ((fog.hp || 1) - 1) * 0.3;
      scene.add(handle.group);
      fogRefs.current.set(fog.id, { handle, anim: 0, baseScale, lastDmg: 0, flash: 0 });
    });

    treasureRefs.current.clear();
    treasureSeeds.forEach((treasure) => {
      const group = createTreasureMesh();
      group.position.set(treasure.x, 0.85, treasure.z);
      scene.add(group);
      treasureRefs.current.set(treasure.id, { group, anim: 0 });
    });

    const clouds = new THREE.Group();
    const cloudMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.7 });
    [[-13, 13, -9], [-8, 13, -6], [5, 14, -8], [9, 12, 3], [13, 13, 10]].forEach(([x, y, z]) => {
      const cloud = new THREE.Group();
      [0, 0.7, -0.7].forEach((offset, i) => {
        const puff = new THREE.Mesh(new THREE.SphereGeometry(0.62 - i * 0.06, 16, 10), cloudMat);
        puff.position.x = offset;
        puff.scale.set(1.45, 0.48, 0.72);
        cloud.add(puff);
      });
      cloud.position.set(x, y, z);
      clouds.add(cloud);
    });
    scene.add(clouds);

    // 숨은 이스터에그: 은은한 반짝임 기둥 (자세히 보면 보이는 정도)
    const eggMarkers = [];
    easterEggs.forEach((egg) => {
      const g = new THREE.Group();
      // 아주 작고 희미하게 — 바로 앞까지 가야 겨우 반짝임이 보인다 (찾기 어렵게)
      const sparkle = new THREE.Mesh(
        new THREE.OctahedronGeometry(0.11, 0),
        mat(0xfff2b0, { emissive: new THREE.Color(0xffe08a), emissiveIntensity: 0.4, roughness: 0.3, transparent: true, opacity: 0.4 })
      );
      sparkle.position.y = 0.5;
      const halo = new THREE.Mesh(
        new THREE.RingGeometry(0.2, 0.25, 18),
        new THREE.MeshBasicMaterial({ color: 0xffe08a, transparent: true, opacity: 0.1, side: THREE.DoubleSide })
      );
      halo.rotation.x = -Math.PI / 2;
      halo.position.y = 0.05;
      g.add(sparkle, halo);
      g.position.set(egg.x, 0, egg.z);
      scene.add(g);
      eggMarkers.push({ id: egg.id, group: g, sparkle });
    });

    // 분실물: 땅 마커 + 주인 위 안내 표식(들고 있을 때만) + 플레이어 머리 위 들고다니기 스프라이트
    const lostMarkers = lostItems.map((item) => {
      const marker = createLostMarker(item.icon);
      marker.group.position.set(item.x, 0, item.z);
      scene.add(marker.group);
      // 주인 NPC 위 안내 표식 (평소 숨김, 해당 물건을 들었을 때만 표시)
      const beacon = new THREE.Group();
      const pin = makeEmojiSprite("📍", 0.9);
      pin.position.y = 0;
      beacon.add(pin);
      const ownerQuest = quests.find((q) => q.id === item.owner);
      beacon.position.set(ownerQuest ? ownerQuest.pos[0] : 0, 3.1, ownerQuest ? ownerQuest.pos[1] : 0);
      beacon.visible = false;
      scene.add(beacon);
      // 들고다니기 스프라이트 (플레이어 머리 위에 부착, 평소 숨김)
      const carried = makeEmojiSprite(item.icon, 0.8);
      carried.position.set(0, 2.5, 0);
      carried.visible = false;
      playerChar.group.add(carried);
      return { id: item.id, marker, beacon, carried };
    });

    // 안개 빌런 모델 (최대 3마리)
    const villainModels = (villainsRef?.current || []).map((v) => {
      const vm = createVillainModel();
      vm.group.position.set(v.x, 1.4, v.z);
      scene.add(vm.group);
      return vm;
    });

    sceneRef.current = { scene, camera, renderer };
    if (import.meta.env.DEV) {
      globalThis.__cbRenderer = renderer;
      globalThis.__cbCam = {
        camera,
        get yaw() { return camYaw; },
        set yaw(v) { camYaw = v; },
        get lift() { return camLift; },
        set lift(v) { camLift = v; },
        frame: V3,
        solids,
        canopies,
        get houseBoxes() { return houseBoxes.map(({ x, z, cos, sin, k }) => ({ x, z, cos, sin, k })); },
        get fountain() { return { ...fountainFade }; },
        fogs: () => fogsRef.current.map((f) => ({ x: f.x, z: f.z, cleared: !!f.cleared, see: fogRefs.current.get(f.id)?.see ?? 1 })),
        npcs: () => {
          const out = [];
          questRefs.current.forEach((ref) => out.push({ x: ref.pos[0], z: ref.pos[1], shown: ref.group.visible }));
          return out;
        },
        resolve: (x, z) => {
          const o = resolveSolids(x, z);
          return [o.x, o.z];
        },
      };
    }

    // 가려진 동안(첫 화면·대화창·엔딩)에는 그리기를 멈춘다. 그때도 한 장은 다시 그려야 하는
    // 경우(화면 회전·크기 변경은 캔버스를 비운다)에 이 값을 켠다.
    let forceFrame = false;
    let resizeQueued = false;
    const onResize = () => {
      if (!mount.clientWidth || !mount.clientHeight) return;
      forceFrame = true;
      const nextAspect = mount.clientWidth / mount.clientHeight;
      if (view3) {
        frameV3(mount.clientWidth, mount.clientHeight);
        camera.aspect = nextAspect;
        camera.fov = V3.fov; // 세로 화면은 조금 넓게 본다 (frameV3)
      } else {
        camera.left = (-cameraSize * nextAspect) / 2;
        camera.right = (cameraSize * nextAspect) / 2;
        camera.top = cameraSize / 2;
        camera.bottom = -cameraSize / 2;
      }
      camera.updateProjectionMatrix();
      // updateStyle=true(기본): 회전·리사이즈 시 캔버스의 인라인 크기까지 갱신해야
      // 캔버스가 항상 컨테이너를 꽉 채운다. (false면 회전 후 이전 방향 크기가 남아
      // 캔버스가 한쪽에만 그려지고 나머지가 검게 남는 버그가 생긴다.)
      renderer.setPixelRatio(Math.min(window.devicePixelRatio, pixelCap));
      renderer.setSize(mount.clientWidth, mount.clientHeight);
    };
    window.addEventListener("resize", onResize);
    // 창/컨테이너 크기 변화를 요소 단위로 즉시 추적 (window resize보다 촘촘하고 확실).
    // rAF로 한 프레임에 한 번만 반영해 ResizeObserver 루프 경고를 피한다.
    const ro = new ResizeObserver(() => {
      if (resizeQueued) return;
      resizeQueued = true;
      requestAnimationFrame(() => {
        resizeQueued = false;
        onResize();
      });
    });
    ro.observe(mount);

    // 이동 물리 + 카메라 추적 + 연출을 단일 rAF 루프에서 처리한다.
    let raf = 0;
    let last = performance.now();
    let lastSync = 0;
    let lastBlockedToast = 0;
    // 발열 완화: 120Hz(ProMotion) 태블릿에서도 최대 프레임을 제한한다
    const FRAME_MS = lowPower || touchDevice ? 1000 / 30 : 1000 / 60;
    let lastFrame = 0;
    const IDLE_SETTLE_MS = 600;
    let idleSince = 0; // 가려진 상태가 시작된 때 (0 = 게임 중)
    const camTarget = new THREE.Vector3();
    const bloomM4 = new THREE.Matrix4();
    const bloomQ = new THREE.Quaternion();
    const bloomS = new THREE.Vector3();
    const bloomP = new THREE.Vector3();

    const chunkMeshes = [];
    let cullTick = 7;
    if (view3) {
      scene.traverse((o) => {
        if (o.isInstancedMesh && o.userData.chunk && o.boundingSphere) chunkMeshes.push(o);
      });
    }

    const animate = () => {
      raf = requestAnimationFrame(animate);
      // 백그라운드 탭이면 렌더·연산 전부 건너뛴다
      if (document.hidden) {
        last = performance.now();
        forceFrame = true; // 다시 보일 때 멈춰 있던 화면도 한 장은 새로 그린다
        return;
      }
      const now = performance.now();
      // 첫 화면·대화창·엔딩처럼 3D가 가려지거나 흐리게 깔린 동안:
      // 열리는 순간의 움직임만 0.6초 마무리해 그리고, 그 뒤로는 계산도 그리기도 멈춘다.
      // (학생이 가장 오래 머무는 '읽는 시간'에 기기가 쉬게 된다. 닫으면 바로 이어진다)
      const running = runningRef.current;
      if (running) idleSince = 0;
      else if (!idleSince) idleSince = now;
      if (!running && !forceFrame && now - idleSince > IDLE_SETTLE_MS) {
        last = now;
        return;
      }
      const frameGap = running ? FRAME_MS : 1000 / 20;
      if (!forceFrame && now - lastFrame < frameGap - 1) return;
      forceFrame = false;
      lastFrame = now;
      const dt = Math.min((now - last) / 1000, 0.05);
      last = now;
      const t = now * 0.001;
      const player = playerRef.current;

      if (running) {
        const input = inputRef.current;
        let ix = input.joy.x;
        let iy = input.joy.y;
        if (input.keys.has("up")) iy -= 1;
        if (input.keys.has("down")) iy += 1;
        if (input.keys.has("left")) ix -= 1;
        if (input.keys.has("right")) ix += 1;
        const len = Math.hypot(ix, iy);
        if (len > 0.05) {
          const nx = ix / Math.max(len, 1);
          const ny = iy / Math.max(len, 1);
          // 화면 기준 입력을 아이소메트릭 월드 축으로 변환 (화면 위 = 월드 -x,-z)
          let wx = (nx + ny) / Math.SQRT2;
          let wz = (ny - nx) / Math.SQRT2;
          if (view3) {
            // 3인칭: 위 = 카메라가 보는 쪽으로 달리기, 좌우 = 그쪽으로 달리며 시점도 따라 돈다
            camYaw -= nx * V3.turn * dt;
            const fx = -Math.sin(camYaw), fz = -Math.cos(camYaw);
            const rx = Math.cos(camYaw), rz = -Math.sin(camYaw);
            wx = fx * -ny + rx * nx;
            wz = fz * -ny + rz * nx;
          }
          // 반짝 부스트 중이면 1.5배 속도
          const speed = MOVE_SPEED * (boostUntilRef?.current > Date.now() ? 1.5 : 1);
          let tx = clamp(player.x + wx * speed * dt, -HALF + 1, HALF - 1);
          let tz = clamp(player.z + wz * speed * dt, -HALF + 1, HALF - 1);
          if (view3) {
            const out = resolveSolids(tx, tz);
            tx = out.x;
            tz = out.z;
          }
          const blocked = fogsRef.current.some(
            (fog) => !fog.cleared && Math.hypot(fog.x - tx, fog.z - tz) < 1.65
          );
          // NPC 단상·분수대·연못·섬 밖은 조용히 막는다
          const bump =
            quests.some((quest) => Math.hypot(quest.pos[0] - tx, quest.pos[1] - tz) < 1.5) ||
            Math.hypot(tx, tz) < 2.1 ||
            Math.hypot(tx, tz) > HALF - 1.2 ||
            TERRAIN.waterSet.has(`${Math.round(tx)},${Math.round(tz)}`);
          if (bump) {
            // 이동만 멈추고 토스트는 띄우지 않는다
          } else if (blocked) {
            // 갇힘 방지: 빌런이 발밑 장벽을 되살려 끼었을 때, 겹친 장벽에서
            // '멀어지는' 이동은 허용해 탈출시킨다 (그렇지 않으면 사방이 막혀 못 나옴)
            const overlap = fogsRef.current.filter(
              (fog) => !fog.cleared && Math.hypot(fog.x - player.x, fog.z - player.z) < 1.75
            );
            let escaping = false;
            if (overlap.length) {
              const nearest = overlap.reduce((a, b) =>
                Math.hypot(b.x - player.x, b.z - player.z) < Math.hypot(a.x - player.x, a.z - player.z) ? b : a
              );
              escaping =
                Math.hypot(nearest.x - tx, nearest.z - tz) >
                Math.hypot(nearest.x - player.x, nearest.z - player.z);
            }
            if (escaping) {
              player.x = tx;
              player.z = tz;
            } else if (now - lastBlockedToast > 1600) {
              lastBlockedToast = now;
              onBlockedRef.current?.();
            }
          } else {
            player.x = tx;
            player.z = tz;
          }
          // 모델 정면은 -z: rotation.y=θ일 때 정면 벡터는 (-sinθ, -cosθ)
          player.dir = Math.atan2(-wx, -wz);
          player.moving = true;
        } else {
          player.moving = false;
        }
      }

      playerChar.group.position.set(
        player.x,
        player.moving ? Math.abs(Math.sin(t * 11)) * 0.09 : 0,
        player.z
      );
      playerChar.group.rotation.y = lerpAngle(playerChar.group.rotation.y, player.dir, 0.28);
      if (playerChar.parts.ring) {
        // 그룹이 걸을 때 통통 뛰어도 링은 바닥에 붙어 있게 (그룹 배율 1.04 보정)
        playerChar.parts.ring.position.y = (tileTopAt(player.x, player.z) + 0.015 - playerChar.group.position.y) / 1.04;
      }
      applyWalkPose(playerChar.parts, t, player.moving);

      if (view3) {
        player.camYaw = camYaw; // 빛구슬을 「보는 쪽」으로 쏠 때 쓴다
        const sy = Math.sin(camYaw);
        const cyw = Math.cos(camYaw);
        const camH = V3.height + camLift * 1.7;
        const fullX = player.x + sy * V3.dist;
        const fullZ = player.z + cyw * V3.dist;
        // 카메라는 늘 같은 거리·높이에 선다 — 가리는 것은 카메라를 당기지 않고 잠깐 줄이거나 비쳐 보이게 한다(hideBlockers).
        // 그래서 캐릭터가 화면에서 차지하는 자리가 늘 같고, 안내·단추와 겹치지 않는다.
        camTarget.set(fullX, camH, fullZ);
        camera.position.lerp(camTarget, 0.16);
        // 몸 한가운데가 늘 화면의 같은 자리에 오도록 기울기를 맞춘다 (위아래로 끌어도)
        const tilt = Math.atan2(camH - 1, V3.dist) - V3.mid;
        camera.lookAt(player.x - sy * 1.6, camH - (V3.dist + 1.6) * Math.tan(tilt), player.z - cyw * 1.6);
        hideBlockers(player.x, player.z, camera.position.x, camera.position.y, camera.position.z);
        if (lantern) {
          const sw = player.moving ? Math.sin(t * 11) * 0.16 : Math.sin(t * 1.9) * 0.05;
          lantern.pivot.rotation.z += (sw - lantern.pivot.rotation.z) * 0.2;
          lantern.pivot.rotation.x += ((player.moving ? -0.24 : 0) - lantern.pivot.rotation.x) * 0.1;
        }
      } else {
        camTarget.set(player.x + 7.8, 8.4, player.z + 7.8);
        camera.position.lerp(camTarget, 0.16);
        camera.lookAt(camera.position.x - 7.8, 0.9, camera.position.z - 7.8);
      }

      // [맛보기] 3인칭에서는 해가 낮게 떠서 차츰 올라온다 (새벽의 긴 그림자)
      sun.position.set(player.x + 8, view3 ? 3.2 + 10.8 * pShown : 14, player.z + 9);
      sun.target.position.set(player.x, 0, player.z);

      clouds.position.x = player.x * 0.7 + Math.sin(t * 0.08) * 0.8;
      clouds.position.z = player.z * 0.7;

      fountainOrb.position.y = 1.68 + Math.sin(t * 2.2) * 0.08;

      // 이스터에그 반짝임: 회전·부유, 발견되면 숨김
      eggMarkers.forEach((m, i) => {
        const found = !!foundEggsRef?.current?.[m.id];
        m.group.visible = !found;
        if (!found) {
          m.sparkle.rotation.y += 0.03;
          m.sparkle.position.y = 0.5 + Math.sin(t * 2 + i) * 0.1;
        }
      });

      // 안개 빌런 3마리: 배회 이동, 진정(스턴) 시 밝아지고 멈춤
      const villainList = villainsRef?.current || [];
      const villainNow = Date.now();
      villainModels.forEach((vm, vi) => {
        const v = villainList[vi];
        if (!v || !v.active) { vm.group.visible = false; return; }
        vm.group.visible = true;
        const isStunned = v.stunUntil > villainNow;
        if (Math.hypot(v.x - v.tx, v.z - v.tz) < 2) {
          const revive = fogsRef.current.find(
            (f) => f.cleared && Math.hypot(f.x - v.x, f.z - v.z) < 38 && Math.random() < 0.5
          );
          if (revive) { v.tx = revive.x; v.tz = revive.z; }
          else { v.tx = (Math.random() * 2 - 1) * 46; v.tz = (Math.random() * 2 - 1) * 46; }
        }
        const prog = progressRef.current || 0;
        const speed = isStunned ? 0 : 3.4 * (1 - prog * 0.4);
        const dx = v.tx - v.x, dz = v.tz - v.z;
        const dd = Math.hypot(dx, dz);
        if (dd > 0.1 && !isStunned) {
          v.x += (dx / dd) * speed * dt;
          v.z += (dz / dd) * speed * dt;
        }
        vm.group.position.set(v.x, 1.4 + Math.sin(t * 2 + vi) * 0.16, v.z);
        vm.group.rotation.y = Math.atan2(dx, dz) + Math.PI;
        vm.ring.rotation.z += dt * (isStunned ? 0.4 : 2.2);
        vm.bodyMat.emissiveIntensity = isStunned ? 1.3 : 0.4;
        vm.bodyMat.color.setHex(isStunned ? 0xc9b8f0 : 0x5a4a7a);
      });

      // 진행도에 따라 전역 안개가 서서히 걷힌다
      if (demoLift && running) {
        // 시연: 2초 뒤부터 3초마다 신뢰가 한 칸(0.2)씩 오른다(2·5·8·11·14초). 다 걷히면 7초 머물다 처음으로
        demoClock += dt;
        trustOverride = Math.min(1, Math.floor((demoClock + 1) / 3) * 0.2);
        if (demoClock > 21) demoClock = 0;
      }
      const progressNow = trustNow();
      if (view3) {
        // 신뢰의 빛: 처음엔 캐릭터 둘레만 밝고, 신뢰가 쌓일수록 빛이 넓어지며 어두운 안개가 걷힌다
        const p = progressNow;
        // 신뢰가 오른 순간 → 빛 물결이 발밑에서 퍼지고 안개가 한 번에 밀려난다
        if (p > liftFrom + 0.004) {
          liftT = 0;
          liftX = player.x;
          liftZ = player.z;
        }
        liftFrom = p;
        let push = 0;
        if (liftT >= 0) {
          liftT += dt / 2.6;
          if (liftT >= 1) {
            liftT = -1;
            liftRing.visible = false;
          } else {
            push = Math.sin(Math.PI * liftT);
            const k = 1 - Math.pow(1 - liftT, 3);
            liftRing.visible = true;
            liftRing.position.set(liftX, tileTopAt(liftX, liftZ) + 0.14, liftZ);
            liftRing.scale.setScalar(2 + k * (19 + 101 * p) * 0.95);
            liftRing.material.opacity = 0.95 * Math.pow(1 - liftT, 1.3);
          }
        }
        pShown += (p - pShown) * (liftT >= 0 ? 0.06 : 0.02);
        const q = pShown;
        applyV3Look(q, push);
        trustLight.intensity = (8 + 7 * q) * (1 - 0.85 * q * q) * (1 + 1.1 * push);
        trustLight.distance = 13 + 22 * q;
        const flick = 0.92 + Math.sin(t * 7.3) * 0.04 + Math.sin(t * 12.1) * 0.03;
        lantern.glow.scale.setScalar((2.3 + 0.8 * q + 1.3 * push) * flick);
        lantern.glow.material.opacity = (0.98 - 0.3 * q) * flick;
        // 안개 너머(완전히 안개 색이 되는 거리 밖)의 땅·나무 묶음은 그리지 않는다 — 보이는 것은 그대로, 일만 줄어든다
        cullTick = (cullTick + 1) % 8;
        if (cullTick === 0) {
          const lim = scene.fog.far + 3;
          for (let i = 0; i < chunkMeshes.length; i += 1) {
            const m = chunkMeshes[i];
            const bs = m.boundingSphere;
            m.visible = Math.hypot(bs.center.x - camera.position.x, bs.center.z - camera.position.z) - bs.radius < lim;
          }
        }
        const pulse = 1 + Math.sin(t * 2.4) * 0.04;
        trustGlow.position.set(player.x, tileTopAt(player.x, player.z) + 0.05, player.z);
        trustGlow.scale.setScalar((4.2 + 6.5 * q) * pulse);
        trustGlow.material.opacity = 0.2 * (1 - 0.7 * q);
        // 안개 뭉치: 빛이 닿는 가장자리에 떠 있다가, 빛이 넓어지면 멀리 밀려나며 옅어진다
        const edge = scene.fog.near + 0.55 * (scene.fog.far - scene.fog.near);
        const mistFade = 1 - smooth(0.5, 0.92, q);
        V3C.tmp.copy(skyNow).lerp(V3C.mistTint, 0.22);
        mist.forEach((m) => {
          const a = m.a + t * m.w;
          const r = edge * m.rk;
          const size = m.s * (0.75 + r / 30);
          m.sprite.visible = mistFade > 0.01;
          m.sprite.position.set(player.x + Math.cos(a) * r, m.h + Math.sin(t * 0.5 + m.ph) * 0.35, player.z + Math.sin(a) * r);
          m.sprite.scale.set(size * 1.7, size, 1);
          m.sprite.material.opacity = m.op * mistFade * (0.8 + 0.2 * Math.sin(t * 0.7 + m.ph));
          m.sprite.material.color.copy(V3C.tmp);
        });
        // 해: 안개가 걷히기 시작할 때 낮은 곳에서 번지듯 떠오른다 (해가 비추는 쪽과 같은 방향)
        sunGlow.position.set(camera.position.x + 0.664 * 150, -6 + 52 * q, camera.position.z + 0.747 * 150);
        sunGlow.scale.setScalar(70 + 30 * q);
        sunGlow.material.opacity = 0.9 * smooth(0.22, 0.5, q) * (1 - 0.45 * smooth(0.8, 1, q));
      } else {
        const targetNear = 24 + 36 * progressNow;
        const targetFar = 60 + 110 * progressNow;
        scene.fog.near += (targetNear - scene.fog.near) * 0.02;
        scene.fog.far += (targetFar - scene.fog.far) * 0.02;
        skyNow.copy(skyFrom).lerp(skyTo, progressNow);
        scene.fog.color.lerp(skyNow, 0.02);
        scene.background.lerp(skyNow, 0.02);
      }

      // NPC: 발견 전에는 안개 고치 속에 숨어 있고, 발견 순간 안개가 흩어지며 등장
      questRefs.current.forEach((entry, id) => {
        const { gem, ring, character, cocoon, pos: questPos } = entry;
        const isDiscovered = !!discoveredRef.current?.[id];
        if (isDiscovered) {
          if (entry.reveal < 1) {
            entry.reveal = Math.min(1, entry.reveal + dt * 1.2);
            const k = entry.reveal;
            character.group.visible = true;
            character.group.scale.setScalar(0.94 * Math.max(0.02, easeOutBack(k)));
            cocoon.group.scale.setScalar(1 + k * 1.4);
            cocoon.material.opacity = 0.82 * (1 - k);
            cocoon.sprite.material.opacity = 1 - k;
            if (k >= 1) {
              cocoon.group.visible = false;
              gem.visible = true;
              ring.visible = true;
            }
          } else {
            gem.rotation.y += 0.025;
            gem.position.y = 2.38 + Math.sin(t * 2.2 + id.length) * 0.12;
            ring.rotation.z += 0.006;
            // NPC는 플레이어가 다가오면 몸을 돌려 마주 본다
            const dx = player.x - questPos[0];
            const dz = player.z - questPos[1];
            const distance = Math.hypot(dx, dz);
            const targetDir = distance < 9
              ? Math.atan2(-dx, -dz)
              : -Math.PI * 0.75 + Math.sin(t * 0.8 + id.length) * 0.2;
            character.group.rotation.y = lerpAngle(character.group.rotation.y, targetDir, 0.06);
            applyWalkPose(character.parts, t + id.length, false);
          }
        } else {
          if (entry.reveal > 0 || gem.visible) {
            // 다시 시작: 재은닉
            entry.reveal = 0;
            character.group.visible = false;
            gem.visible = false;
            ring.visible = false;
            cocoon.group.visible = true;
            cocoon.group.scale.setScalar(1);
            cocoon.material.opacity = 0.82;
            cocoon.sprite.material.opacity = 1;
          }
          cocoon.group.rotation.y = t * 0.25;
          cocoon.group.position.y = Math.sin(t * 1.4 + id.length) * 0.05;
          cocoon.sprite.position.y = 2.55 + Math.sin(t * 2 + id.length) * 0.12;
        }

        // 해결된 거점 둘레에 꽃이 피어난다 (마을이 살아나는 연출)
        const isSolved = !!solvedRef.current?.[id];
        if (entry.beacon) {
          const on = isSolved || entry.questIndex < litParam ? 1 : 0;
          entry.beaconK += (on - entry.beaconK) * 0.04;
          entry.beacon.visible = entry.beaconK > 0.01;
          entry.beacon.material.opacity = entry.beaconK * (0.85 - 0.55 * pShown) * (0.9 + 0.1 * Math.sin(t * 3 + entry.questIndex));
        }
        if (isSolved && entry.bloom < 1) {
          entry.bloom = Math.min(1, entry.bloom + dt * 1.1);
          const bk = easeOutBack(entry.bloom);
          for (let i = 0; i < BLOOMS_PER_QUEST; i += 1) {
            const flower = solveFlowerData[entry.questIndex * BLOOMS_PER_QUEST + i];
            bloomM4.compose(
              bloomP.set(flower.x, 0.28 + 0.28 * entry.bloom, flower.z),
              bloomQ,
              bloomS.setScalar(Math.max(0.001, flower.s * bk))
            );
            solveBlooms.setMatrixAt(entry.questIndex * BLOOMS_PER_QUEST + i, bloomM4);
          }
          solveBlooms.instanceMatrix.needsUpdate = true;
        } else if (!isSolved && entry.bloom > 0) {
          entry.bloom = 0;
          for (let i = 0; i < BLOOMS_PER_QUEST; i += 1) {
            const flower = solveFlowerData[entry.questIndex * BLOOMS_PER_QUEST + i];
            bloomM4.compose(bloomP.set(flower.x, 0.5, flower.z), bloomQ, bloomS.setScalar(0.001));
            solveBlooms.setMatrixAt(entry.questIndex * BLOOMS_PER_QUEST + i, bloomM4);
          }
          solveBlooms.instanceMatrix.needsUpdate = true;
        }
      });

      // 빛장벽: 맞으면 번쩍이며 갈라지고(hp), 깨지는 순간 떠오르며 녹아 사라진다
      fogsRef.current.forEach((fog) => {
        const entry = fogRefs.current.get(fog.id);
        if (!entry) return;
        const { group, mats } = entry.handle;
        const base = entry.baseScale || 1;
        if (!fog.cleared) {
          if (entry.anim > 0) {
            entry.anim = 0;
            mats[1].opacity = 0.62;
            group.position.y = 1.05;
          }
          // 피격 감지 → 번쩍임
          const dmg = fog.dmg || 0;
          if (dmg > entry.lastDmg) {
            entry.lastDmg = dmg;
            entry.flash = 1;
          }
          if (entry.flash > 0) entry.flash = Math.max(0, entry.flash - dt * 4);
          mats[0].emissiveIntensity = 0.26 + entry.flash * 1.6;
          // 뒤에서 보기에서 카메라와 캐릭터 사이에 끼면 비쳐 보인다 (see: 1 = 평소, 0 = 비침)
          const seeK = 0.2 + 0.8 * (entry.see ?? 1);
          mats[0].opacity = 0.86 * seeK;
          mats[1].opacity = 0.62 * seeK;
          // 맞을수록 작아지고(균열) 흔들림
          const dmgRatio = (fog.hp || 1) > 0 ? dmg / (fog.hp || 1) : 0;
          const shrink = 1 - dmgRatio * 0.26;
          const wobble = 1 + Math.sin(t * 1.6 + fog.x) * 0.05 + entry.flash * 0.08;
          group.visible = true;
          group.scale.setScalar(base * shrink * wobble);
        } else if (entry.anim < 1) {
          entry.anim = Math.min(1, entry.anim + dt * 1.6);
          const k = entry.anim;
          group.visible = k < 1;
          group.scale.setScalar(base * (1 + k * 0.9));
          group.position.y = 1.05 + k * 1.4;
          group.rotation.y += dt * 2.5;
          mats[0].opacity = 0.86 * (1 - k);
          mats[1].opacity = 0.62 * (1 - k);
        }
      });

      // 마음 조각: 둥실거리다가 주우면 위로 솟으며 사라진다
      treasuresRef.current?.forEach((treasure, index) => {
        const entry = treasureRefs.current.get(treasure.id);
        if (!entry) return;
        if (!treasure.found) {
          if (entry.anim > 0) {
            entry.anim = 0;
            entry.group.scale.setScalar(1);
          }
          entry.group.visible = true;
          entry.group.position.y = 0.85 + Math.sin(t * 2.4 + index) * 0.12;
          entry.group.rotation.y = t * 1.6 + index;
        } else if (entry.anim < 1) {
          entry.anim = Math.min(1, entry.anim + dt * 3.2);
          const k = entry.anim;
          entry.group.visible = k < 1;
          entry.group.scale.setScalar(1 + k * 1.2);
          entry.group.position.y = 0.85 + k * 1.6;
          entry.group.rotation.y += dt * 9;
        }
      });

      // 분실물: 땅 마커(둥실) / 들고다니기 / 주인 안내 표식
      const carriedId = carryingRef?.current || null;
      const lostList = lostRef?.current || [];
      lostMarkers.forEach((lm, i) => {
        const state = lostList.find((l) => l.id === lm.id);
        const onGround = state ? state.status === "ground" : true;
        const isCarried = carriedId === lm.id;
        lm.marker.group.visible = onGround && !isCarried;
        if (lm.marker.group.visible) {
          // 내려놓은 위치를 따라가도록 매 프레임 좌표를 상태에서 읽는다 (드롭 시 그 자리에 놓임)
          if (state && typeof state.x === "number") {
            lm.marker.group.position.x = state.x;
            lm.marker.group.position.z = state.z;
          }
          lm.marker.item.position.y = 0.72 + Math.sin(t * 2.2 + i) * 0.09;
          lm.marker.q.position.y = 1.42 + Math.sin(t * 2.2 + i + 0.6) * 0.07;
        }
        lm.carried.visible = isCarried;
        if (isCarried) lm.carried.position.y = 2.5 + Math.sin(t * 4) * 0.06;
        lm.beacon.visible = isCarried;
        if (isCarried) lm.beacon.children[0].position.y = Math.sin(t * 3.2) * 0.18;
      });

      // 다른 탐험가(피어): 위치 보간 + 이동 중이면 걷기 모션
      peerRefs.current.forEach((entry) => {
        const { character, target } = entry;
        const g = character.group;
        g.position.x += (target.x - g.position.x) * 0.22;
        g.position.z += (target.z - g.position.z) * 0.22;
        g.rotation.y = lerpAngle(g.rotation.y, target.dir, 0.22);
        const peerMoving = now - entry.lastMoveAt < 400;
        g.position.y = peerMoving ? Math.abs(Math.sin(t * 11)) * 0.09 : 0;
        applyWalkPose(character.parts, t, peerMoving);
      });

      if (now - lastSync > SYNC_INTERVAL) {
        lastSync = now;
        onSyncRef.current?.({ x: player.x, z: player.z, dir: player.dir, cam: view3 ? camYaw : Math.PI / 4 });
      }

      if (shadowEvery > 1) {
        shadowTick = (shadowTick + 1) % shadowEvery;
        if (shadowTick === 0) renderer.shadowMap.needsUpdate = true;
      }
      renderer.render(scene, camera);
    };
    animate();

    // 미리 보기(개발 화면에서만): L = 신뢰 한 칸 올리기, K = 내리기 (걷히는 순간을 눌러서 보기)
    const onTrustKey = (event) => {
      const tag = event.target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      const key = (event.key || "").toLowerCase();
      if (key !== "l" && key !== "k") return;
      trustOverride = clamp(trustNow() + (key === "l" ? 0.125 : -0.125), 0, 1);
    };
    const previewKeys = view3 && (import.meta.env.DEV || params.has("trust") || demoLift);
    if (previewKeys) window.addEventListener("keydown", onTrustKey);

    // 3인칭: 화면을 끌어서 둘러본다 (좌우 = 돌아보기, 위아래 = 올려다보기·내려다보기)
    const canvasEl = renderer.domElement;
    let dragId = null;
    let dragX = 0;
    let dragY = 0;
    const onDragStart = (event) => {
      if (dragId != null || !runningRef.current) return;
      if (event.pointerType === "mouse" && event.button !== 0) return;
      dragId = event.pointerId;
      dragX = event.clientX;
      dragY = event.clientY;
      canvasEl.setPointerCapture?.(event.pointerId);
      canvasEl.style.cursor = "grabbing";
    };
    const onDragMove = (event) => {
      if (event.pointerId !== dragId) return;
      const dx = event.clientX - dragX;
      const dy = event.clientY - dragY;
      dragX = event.clientX;
      dragY = event.clientY;
      camYaw -= dx * 0.0055;
      camLift = clamp(camLift + dy * 0.004, -0.6, 1);
    };
    const onDragEnd = (event) => {
      if (event.pointerId !== dragId) return;
      dragId = null;
      canvasEl.style.cursor = "grab";
    };
    if (view3) {
      canvasEl.style.touchAction = "none";
      canvasEl.style.cursor = "grab";
      canvasEl.addEventListener("pointerdown", onDragStart);
      canvasEl.addEventListener("pointermove", onDragMove);
      canvasEl.addEventListener("pointerup", onDragEnd);
      canvasEl.addEventListener("pointercancel", onDragEnd);
    }

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      window.removeEventListener("resize", onResize);
      window.removeEventListener("keydown", onTrustKey);
      canvasEl.removeEventListener("pointerdown", onDragStart);
      canvasEl.removeEventListener("pointermove", onDragMove);
      canvasEl.removeEventListener("pointerup", onDragEnd);
      canvasEl.removeEventListener("pointercancel", onDragEnd);
      sceneAlive = false;
      groundTexture?.dispose();
      mistTex?.dispose();
      glowTex?.dispose();
      ringTex?.dispose();
      disposeScene(scene, renderer);
      if (renderer.domElement.parentNode === mount) mount.removeChild(renderer.domElement);
      sceneRef.current = null;
      peerRefs.current.clear();
      projectileRefs.current.clear();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    quests.forEach((quest) => {
      const entry = questRefs.current.get(quest.id);
      if (entry) {
        entry.group.scale.setScalar(solved[quest.id] ? 0.72 : 1);
        entry.gem.material.emissiveIntensity = solved[quest.id] ? 1.4 : 0.55;
      }
    });
  }, [solved]);

  useEffect(() => {
    const world = sceneRef.current;
    if (!world) return;
    const liveIds = new Set(peers.map((peer) => peer.id));

    peers.forEach((peer) => {
      let entry = peerRefs.current.get(peer.id);
      if (!entry) {
        const character = createCharacterModel({
          color: parseInt(String(peer.color).replace("#", ""), 16) || 0x38bdf8,
          hair: peer.hair || 0x26314d,
          rich: view === "third",
        });
        character.group.position.set(peer.player.x, 0, peer.player.z);
        world.scene.add(character.group);
        entry = { character, target: { ...peer.player }, lastMoveAt: 0 };
        peerRefs.current.set(peer.id, entry);
      }
      const movedDistance = Math.hypot(peer.player.x - entry.target.x, peer.player.z - entry.target.z);
      if (movedDistance > 0.05) entry.lastMoveAt = performance.now();
      entry.target = { ...peer.player };
    });

    peerRefs.current.forEach((entry, id) => {
      if (!liveIds.has(id)) {
        world.scene.remove(entry.character.group);
        peerRefs.current.delete(id);
      }
    });
  }, [peers]);

  useEffect(() => {
    const world = sceneRef.current;
    if (!world) return;
    const liveIds = new Set(projectiles.map((projectile) => projectile.id));

    projectiles.forEach((projectile) => {
      let mesh = projectileRefs.current.get(projectile.id);
      if (!mesh) {
        mesh = new THREE.Mesh(
          new THREE.SphereGeometry(0.18, 18, 14),
          mat(0xfff7a8, {
            roughness: 0.18,
            emissive: new THREE.Color(0xffd166),
            emissiveIntensity: 1.4,
          })
        );
        mesh.castShadow = true;
        world.scene.add(mesh);
        projectileRefs.current.set(projectile.id, mesh);
      }
      mesh.position.set(projectile.x, 1.05, projectile.z);
    });

    projectileRefs.current.forEach((mesh, id) => {
      if (!liveIds.has(id)) {
        world.scene.remove(mesh);
        projectileRefs.current.delete(id);
      }
    });
  }, [projectiles]);

  return <div className="world-canvas" ref={mountRef} aria-label="복셀 공동체 탐험 월드" />;
}
