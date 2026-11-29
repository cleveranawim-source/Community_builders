// 뒤에서 보기(3인칭) 전용 모델 — 가까이서 봐도 사람·분수로 읽히게 둥글게 빚는다.
// 위에서 보는 화면은 이 파일을 쓰지 않는다(예전 모습 그대로).
//
// 캐릭터: 둥근 머리·몸통·관절(무릎·팔꿈치)이 있는 아이. 색은 꼭짓점에 입혀서
//         움직이는 덩어리 하나가 그리기 한 번이 되게 했다(예전 상자 모델보다 그리기 횟수가 적다).
// 분수:   돌 수반 두 단 + 고인 물 + 떨어지는 물줄기 + 물보라.
import * as THREE from "three";
import { mergeGeometries, mergeVertices } from "three/addons/utils/BufferGeometryUtils.js";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";

const PI = Math.PI;
const toColor = (v) => (v && v.isColor ? v.clone() : new THREE.Color(v));
const blend = (a, b, k) => toColor(a).lerp(toColor(b), k);
const clamp01 = (v) => Math.min(1, Math.max(0, v));
const smooth = (v) => {
  const x = clamp01(v);
  return x * x * (3 - 2 * x);
};
const lerp = (a, b, k) => a + (b - a) * k;

const sph = (r, w = 12, h = 8) => new THREE.SphereGeometry(r, w, h);
const ball = (rx, ry, rz, w = 12, h = 8) => new THREE.SphereGeometry(1, w, h).scale(rx, ry, rz);
const cyl = (rt, rb, h, n = 10, open = false) => new THREE.CylinderGeometry(rt, rb, h, n, 1, open);
const capsule = (r, len, n = 10, capSeg = 4) => new THREE.CapsuleGeometry(r, len, capSeg, n);
const rbox = (w, h, d, r, seg = 3) => new RoundedBoxGeometry(w, h, d, seg, r);

// 도형에 색을 입힌다. shade(color, x, y, z) 로 꼭짓점마다 조금씩 바꿀 수 있다.
const tmpColor = new THREE.Color();
function paint(geo, color, shade) {
  const g = geo.index ? geo : mergeVertices(geo); // 둥근 상자는 색인이 없다 → 나머지와 맞춘다
  const base = toColor(color);
  const pos = g.attributes.position;
  const arr = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i += 1) {
    tmpColor.copy(base);
    if (shade) shade(tmpColor, pos.getX(i), pos.getY(i), pos.getZ(i));
    arr[i * 3] = tmpColor.r;
    arr[i * 3 + 1] = tmpColor.g;
    arr[i * 3 + 2] = tmpColor.b;
  }
  g.setAttribute("color", new THREE.BufferAttribute(arr, 3));
  return g;
}

// 캐릭터 재질은 하나를 모두가 같이 쓴다. 어두운 안개 속에서 머리·바지 같은
// 짙은 색이 까맣게 뭉개지지 않도록, 짙은 색일수록 제 색을 조금 더 띄운다.
let sharedBodyMat = null;
function bodyMaterial() {
  if (!sharedBodyMat) {
    sharedBodyMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.66, metalness: 0.02 });
    sharedBodyMat.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace(
        "#include <emissivemap_fragment>",
        `#include <emissivemap_fragment>
        #if defined( USE_COLOR ) || defined( USE_COLOR_ALPHA )
          float cbLum = dot( vColor.rgb, vec3( 0.2126, 0.7152, 0.0722 ) );
          totalEmissiveRadiance += vColor.rgb * mix( 0.62, 0.16, smoothstep( 0.02, 0.16, cbLum ) );
        #endif`
      );
    };
    sharedBodyMat.customProgramCacheKey = () => "cb-rich-body";
  }
  return sharedBodyMat;
}

let sharedShadow = null;
function shadowParts() {
  if (!sharedShadow) {
    const geo = new THREE.CircleGeometry(0.3, 24);
    geo.rotateX(-PI / 2);
    sharedShadow = {
      geo,
      mat: new THREE.MeshBasicMaterial({ color: 0x0c1220, transparent: true, opacity: 0.24, depthWrite: false }),
    };
  }
  return sharedShadow;
}

// ── 얼굴 겉면 (머리통 + 볼·턱 두 덩어리를 합친 모양) ─────────────────────────
const SKULL = { c: [0, 0.2, 0], r: [0.23, 0.223, 0.221] };
const JAW = { c: [0, 0.118, -0.026], r: [0.196, 0.15, 0.182] };
function faceZ(x, y) {
  let z = 0;
  for (const e of [SKULL, JAW]) {
    const u = 1 - ((x - e.c[0]) / e.r[0]) ** 2 - ((y - e.c[1]) / e.r[1]) ** 2;
    if (u > 0) z = Math.min(z, e.c[2] - e.r[2] * Math.sqrt(u));
  }
  return z;
}
// 앞(-z)을 보게 만든 작은 도형을 얼굴 겉면의 (x, y) 자리에 겉면을 따라 붙인다
function stick(geo, x, y, out = 0) {
  const e = 0.004;
  const fx = (faceZ(x + e, y) - faceZ(x - e, y)) / (2 * e);
  const fy = (faceZ(x, y + e) - faceZ(x, y - e)) / (2 * e);
  const n = new THREE.Vector3(fx, fy, -1).normalize();
  return geo
    .rotateX(Math.atan(fy))
    .rotateY(-Math.atan(fx))
    .translate(x + n.x * out, y + n.y * out, faceZ(x, y) + n.z * out);
}

// 몸통 옆모습 [반지름, 높이] — 앞뒤로는 0.74배 납작하다
const TORSO = [
  [0.146, -0.045], [0.154, -0.02], [0.152, 0.05], [0.15, 0.13], [0.158, 0.22],
  [0.164, 0.29], [0.158, 0.335], [0.13, 0.37], [0.085, 0.392], [0.058, 0.402],
];
const TORSO_Z = 0.74;
function torsoR(y) {
  for (let i = 1; i < TORSO.length; i += 1) {
    if (y <= TORSO[i][1]) {
      const [r0, y0] = TORSO[i - 1];
      const [r1, y1] = TORSO[i];
      return r0 + ((r1 - r0) * (y - y0)) / (y1 - y0);
    }
  }
  return TORSO[TORSO.length - 1][0];
}
// 몸통 앞 겉면의 z (x, y 자리)
const torsoFront = (x, y) => -TORSO_Z * Math.sqrt(Math.max(0.0004, torsoR(y) ** 2 - x * x));

const HIP_Y = 0.56; // 발바닥에서 골반 관절까지
const KNEE = 0.25; // 골반에서 무릎까지
const EYE_Y = 0.205;
const EYE_TOP = EYE_Y + 0.05;
const HAIR_STYLES = ["bob", "short", "pony", "tuft", "short", "pig", "tuft", "bob", "short", "tuft", "bun", "pig", "pony", "short", "bob", "short"];
const PANTS = [0x2b3a55, 0x39404f, 0x3b5b8c, 0x6b5a44];
const SHOES = [0x263248, 0xf1ece4, 0x8a3b3b, 0x2f5d50];

// 발바닥이 y=0 인 캐릭터. ground(모임 원점에서 땅까지 높이, 세계 단위)만큼 올려 세운다.
export function createRichCharacter({ color, hair = 0x26314d, player = false, seed = 0, ground = 0.27 }) {
  const M = bodyMaterial();
  const sd = Math.abs(Math.floor(seed)) || 0;
  const scale = player ? 1.04 : 0.94;
  const hairStyle = player ? "short" : HAIR_STYLES[sd % HAIR_STYLES.length];
  const top = player ? "jacket" : ["tee", "hoodie", "raglan"][sd % 3];
  const shorts = !player && sd % 4 === 1;
  const longSleeve = top === "hoodie" || top === "jacket" || top === "raglan";

  const skin = toColor(0xffd9bd);
  const skinWarm = blend(skin, 0xe8a583, 0.45);
  const outfit = toColor(color);
  const trim = blend(outfit, 0xffffff, 0.6);
  const deep = blend(outfit, 0x1b2233, 0.28);
  const bodyC = top === "raglan" ? blend(outfit, 0xffffff, 0.62) : outfit;
  const pants = toColor(player ? 0x2b3a55 : PANTS[(sd >> 1) % PANTS.length]);
  const hairC = toColor(hair);
  const hairLight = blend(hairC, 0xffffff, 0.2);
  const shoe = toColor(player ? 0x263248 : SHOES[sd % SHOES.length]);
  const sole = shoe.getHSL({}).l > 0.7 ? toColor(0xc9d2de) : toColor(0xf4f1ea);
  const sock = toColor(0xf4f1ea);
  const white = toColor(0xffffff);

  const mesh = (geos, cast = true) => {
    const m = new THREE.Mesh(mergeGeometries(geos), M);
    m.castShadow = cast;
    return m;
  };

  const group = new THREE.Group();
  const root = new THREE.Group();
  root.position.y = ground / scale;
  const hips = new THREE.Group();
  hips.position.y = HIP_Y;
  root.add(hips);

  const sp = shadowParts();
  const shadow = new THREE.Mesh(sp.geo, sp.mat);
  shadow.position.y = root.position.y + 0.012;
  group.add(shadow, root);

  // ── 다리 ──────────────────────────────────────────────────────────────────
  const buildLeg = (side) => {
    const leg = new THREE.Group();
    leg.position.set(side * 0.098, 0, 0);
    const thigh = [
      paint(sph(0.093, 10, 8), pants),
      paint(cyl(0.093, 0.077, 0.25, 10).translate(0, -0.125, 0), pants),
      paint(sph(0.077, 10, 8).translate(0, -KNEE, 0), shorts ? skin : pants),
    ];
    if (shorts) thigh.push(paint(cyl(0.087, 0.092, 0.045, 10).translate(0, -0.2, 0), blend(pants, 0x000000, 0.14)));
    leg.add(mesh(thigh));
    const knee = new THREE.Group();
    knee.position.y = -KNEE;
    const shin = [
      paint(cyl(0.0778, 0.057, 0.21, 10).translate(0, -0.105, 0), shorts ? skin : pants),
      paint(cyl(0.051, 0.051, 0.07, 10).translate(0, -0.225, 0), sock),
      paint(capsule(0.058, 0.105, 10, 4).rotateX(PI / 2).scale(1, 0.74, 1).translate(0, -0.265, -0.036), shoe),
      paint(capsule(0.062, 0.105, 10, 3).rotateX(PI / 2).scale(1, 0.2, 1).translate(0, -0.298, -0.036), sole),
    ];
    if (!shorts) shin.push(paint(cyl(0.062, 0.065, 0.035, 10).translate(0, -0.2, 0), pants));
    knee.add(mesh(shin));
    leg.add(knee);
    hips.add(leg);
    return { leg, knee };
  };
  const L = buildLeg(-1);
  const R = buildLeg(1);

  hips.add(mesh([paint(capsule(0.104, 0.118, 10, 4).rotateZ(PI / 2).scale(1, 0.92, 0.9).translate(0, -0.005, 0.004), pants)]));

  // ── 몸통 ──────────────────────────────────────────────────────────────────
  const upper = new THREE.Group();
  upper.position.y = 0.05;
  hips.add(upper);
  const profile = TORSO.map(([r, y]) => new THREE.Vector2(r, y));
  const torsoParts = [
    // 아래로 갈수록 조금 짙게 — 옷 주름 그늘
    paint(new THREE.LatheGeometry(profile, 16).scale(1, 1, TORSO_Z), bodyC, (c, x, y) => c.multiplyScalar(0.84 + 0.16 * smooth((y + 0.04) / 0.3))),
    paint(ball(0.058, 0.052, 0.06, 10, 8).translate(-0.178, 0.33, 0), outfit),
    paint(ball(0.058, 0.052, 0.06, 10, 8).translate(0.178, 0.33, 0), outfit),
    paint(new THREE.TorusGeometry(0.066, 0.02, 6, 14).rotateX(PI / 2).translate(0, 0.398, 0), top === "raglan" ? outfit : trim),
    paint(cyl(0.052, 0.056, 0.12, 10).translate(0, 0.44, 0), skin, (c, x, y) => c.lerp(skinWarm, 0.5 * smooth((0.47 - y) / 0.06))),
  ];
  if (top === "tee") {
    torsoParts.push(paint(cyl(0.167, 0.163, 0.045, 16, true).scale(1, 1, 0.74).translate(0, 0.222, 0), trim));
  } else if (top === "hoodie") {
    torsoParts.push(
      paint(ball(0.138, 0.071, 0.092, 12, 8).translate(0, 0.355, 0.085), deep), // 등에 늘어진 모자
      paint(ball(0.1, 0.05, 0.025, 10, 6).translate(0, 0.045, -0.105), deep), // 앞주머니
      paint(cyl(0.006, 0.006, 0.075, 5).translate(-0.03, 0.335, -0.119), white),
      paint(cyl(0.006, 0.006, 0.075, 5).translate(0.03, 0.335, -0.119), white)
    );
  } else if (top === "jacket") {
    torsoParts.push(
      paint(new THREE.BoxGeometry(0.022, 0.4, 0.02).translate(0, 0.17, -0.119), 0xf8fafc), // 지퍼 줄
      paint(cyl(0.158, 0.152, 0.035, 16, true).scale(1, 1, 0.74).translate(0, -0.028, 0), deep) // 밑단
    );
  }
  if (player) {
    // 배낭: 몸체 + 덮개 + 앞주머니 + 어깨끈
    const strap = (side) => {
      const x = side * 0.098;
      const pts = [new THREE.Vector3(side * 0.152, 0.085, 0.05), new THREE.Vector3(side * 0.142, 0.1, -0.058)];
      [0.15, 0.21, 0.27, 0.32, 0.355].forEach((y) => pts.push(new THREE.Vector3(x, y, torsoFront(x, y) - 0.011)));
      pts.push(new THREE.Vector3(x, 0.397, -0.03), new THREE.Vector3(x, 0.4, 0.045), new THREE.Vector3(x, 0.35, 0.125));
      return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 18, 0.0165, 5, false);
    };
    torsoParts.push(
      paint(rbox(0.29, 0.33, 0.15, 0.055, 3).translate(0, 0.185, 0.19), 0xef4444, (c, x, y) => c.multiplyScalar(0.88 + 0.12 * smooth((y - 0.03) / 0.3))),
      paint(rbox(0.3, 0.115, 0.165, 0.045, 2).translate(0, 0.31, 0.192), 0xc93434),
      paint(rbox(0.2, 0.14, 0.05, 0.02, 2).translate(0, 0.115, 0.272), 0xfca5a5),
      paint(strap(-1), 0xb82e2e),
      paint(strap(1), 0xb82e2e)
    );
  }
  const torso = mesh(torsoParts);
  upper.add(torso);
  if (player) {
    // 어두운 길에서 등이 보이도록 빛을 받는 띠
    const band = new THREE.Mesh(
      new THREE.BoxGeometry(0.2, 0.026, 0.012).translate(0, 0.218, 0.2705),
      new THREE.MeshStandardMaterial({ color: 0xfff3b0, roughness: 0.3, emissive: new THREE.Color(0xffe08a), emissiveIntensity: 0.9 })
    );
    upper.add(band);
  }

  // ── 팔 ────────────────────────────────────────────────────────────────────
  const buildArm = (side) => {
    const arm = new THREE.Group();
    arm.position.set(side * 0.198, 0.325, 0);
    const up = longSleeve
      ? [
          paint(sph(0.064, 10, 8), outfit),
          paint(cyl(0.0646, 0.05, 0.19, 10).translate(0, -0.095, 0), outfit),
          paint(sph(0.05, 8, 6).translate(0, -0.19, 0), outfit),
        ]
      : [
          paint(sph(0.064, 10, 8), outfit),
          paint(cyl(0.0646, 0.062, 0.115, 10).translate(0, -0.0575, 0), outfit),
          paint(cyl(0.05, 0.046, 0.1, 10).translate(0, -0.145, 0), skin),
          paint(sph(0.047, 8, 6).translate(0, -0.19, 0), skin),
        ];
    arm.add(mesh(up));
    const elbow = new THREE.Group();
    elbow.position.y = -0.19;
    const fore = [
      paint(cyl(longSleeve ? 0.0506 : 0.0476, longSleeve ? 0.043 : 0.038, 0.16, 10).translate(0, -0.08, 0), longSleeve ? outfit : skin),
      paint(ball(0.039, 0.0525, 0.049, 10, 8).translate(0, -0.2, 0), skin, (c, x, y) => c.lerp(skinWarm, 0.5 * smooth((-0.2 - y) / 0.05))),
      paint(sph(0.021, 6, 5).translate(-side * 0.012, -0.188, -0.045), skin),
    ];
    if (longSleeve) fore.push(paint(cyl(0.046, 0.047, 0.03, 10).translate(0, -0.148, 0), top === "raglan" ? deep : trim));
    elbow.add(mesh(fore));
    arm.add(elbow);
    upper.add(arm);
    return { arm, elbow };
  };
  const AL = buildArm(-1);
  const AR = buildArm(1);

  // ── 머리 ──────────────────────────────────────────────────────────────────
  const head = new THREE.Group();
  head.position.y = 0.485;
  upper.add(head);
  const browC = blend(hairC, 0x2a2016, 0.5);
  const hairShade = (c, x, y) => {
    c.lerp(hairLight, 0.9 * smooth((y - 0.3) / 0.16));
    c.multiplyScalar(0.86 + 0.14 * smooth((y - 0.02) / 0.2));
  };
  const headParts = [
    paint(ball(...SKULL.r, 24, 16).translate(...SKULL.c), skin),
    paint(ball(...JAW.r, 16, 10).translate(...JAW.c), skin, (c, x, y) => c.lerp(skinWarm, 0.35 * smooth((0.04 - y) / 0.07))),
    paint(ball(0.02, 0.045, 0.033, 8, 6).translate(-0.226, 0.172, 0.012), blend(skin, skinWarm, 0.5)),
    paint(ball(0.02, 0.045, 0.033, 8, 6).translate(0.226, 0.172, 0.012), blend(skin, skinWarm, 0.5)),
    paint(stick(ball(0.021, 0.017, 0.02, 8, 6), 0, 0.158, 0.006), blend(skin, skinWarm, 0.6)), // 코
    paint(stick(ball(0.038, 0.026, 0.006, 10, 6), -0.128, 0.118, 0.001), blend(skin, 0xff8a8a, 0.42)), // 볼
    paint(stick(ball(0.038, 0.026, 0.006, 10, 6), 0.128, 0.118, 0.001), blend(skin, 0xff8a8a, 0.42)),
    paint(stick(capsule(0.0105, 0.05, 6, 3).rotateZ(PI / 2 - 0.12), -0.088, 0.272, 0.005), browC),
    paint(stick(capsule(0.0105, 0.05, 6, 3).rotateZ(PI / 2 + 0.12), 0.088, 0.272, 0.005), browC),
    paint(stick(new THREE.TorusGeometry(0.04, 0.0075, 5, 12, PI - 0.7).rotateZ(PI + 0.35).translate(0, 0.024, 0), 0, 0.112, 0.0015), 0xb5525c), // 웃는 입
  ];
  // 속눈썹 줄 (눈을 감으면 눈이 이 줄로 접힌다)
  const lash = () => new THREE.TorusGeometry(0.043, 0.006, 4, 8, 2.2).rotateZ((PI - 2.2) / 2).scale(1, 1.15, 1);
  headParts.push(paint(stick(lash(), -0.085, EYE_Y, 0.004), browC), paint(stick(lash(), 0.085, EYE_Y, 0.004), browC));

  // 머리카락: 뒤로 기운 반구 + 앞머리
  headParts.push(
    paint(new THREE.SphereGeometry(0.247, 20, 7, 0, PI * 2, 0, PI * 0.56).scale(1, 0.985, 0.975).rotateX(0.6).translate(0, 0.2, 0.004), hairC, hairShade)
  );
  const fringe = new THREE.SphereGeometry(0.2525, 10, 3, 1.5 * PI - 1.0, 2.0, 0.27 * PI, 0.12 * PI);
  {
    const p = fringe.attributes.position;
    for (let i = 0; i < p.count; i += 1) {
      if (p.getY(i) < 0.1) {
        const a = Math.atan2(p.getX(i), -p.getZ(i));
        p.setY(i, p.getY(i) + (Math.round((a + 1) / 0.2) % 2 ? 0.016 : -0.014)); // 들쭉날쭉한 앞머리 끝
      }
    }
    fringe.computeVertexNormals();
  }
  headParts.push(paint(fringe.scale(1, 1, 0.94).translate(0, 0.2, 0), hairC, hairShade));

  if (hairStyle === "bob") {
    headParts.push(
      paint(new THREE.SphereGeometry(0.256, 16, 4, 1.5 * PI + 0.8, PI * 2 - 1.6, 0.44 * PI, 0.34 * PI).translate(0, 0.2, 0.004), hairC, hairShade)
    );
  } else if (hairStyle === "pig") {
    [-1, 1].forEach((s) => {
      headParts.push(
        paint(ball(0.064, 0.082, 0.064, 10, 8).translate(s * 0.25, 0.09, 0.05), hairC, hairShade),
        paint(new THREE.TorusGeometry(0.03, 0.012, 5, 10).rotateY(PI / 2).translate(s * 0.212, 0.15, 0.04), trim)
      );
    });
  } else if (hairStyle === "pony") {
    headParts.push(
      paint(new THREE.TorusGeometry(0.036, 0.013, 5, 10).rotateX(0.5).translate(0, 0.275, 0.228), trim),
      paint(capsule(0.052, 0.13, 8, 4).rotateX(-0.55).translate(0, 0.19, 0.285), hairC, hairShade)
    );
  } else if (hairStyle === "tuft") {
    headParts.push(
      paint(new THREE.ConeGeometry(0.05, 0.11, 6).rotateX(-0.6).translate(0, 0.455, -0.07), hairC, hairShade),
      paint(new THREE.ConeGeometry(0.045, 0.095, 6).rotateX(-0.3).rotateZ(0.45).translate(-0.075, 0.445, -0.03), hairC, hairShade),
      paint(new THREE.ConeGeometry(0.045, 0.1, 6).rotateX(-0.25).rotateZ(-0.4).translate(0.07, 0.45, -0.02), hairC, hairShade)
    );
  } else if (hairStyle === "bun") {
    headParts.push(
      paint(sph(0.082, 12, 8).translate(0, 0.45, 0.075), hairC, hairShade),
      paint(new THREE.TorusGeometry(0.05, 0.012, 5, 12).rotateX(PI / 2 - 0.5).translate(0, 0.405, 0.058), trim)
    );
  }

  if (player) {
    const capC = toColor(0xf59e0b);
    headParts.push(
      paint(new THREE.SphereGeometry(0.262, 20, 6, 0, PI * 2, 0, PI * 0.5).scale(1, 0.9, 1).rotateX(0.2).translate(0, 0.235, 0), capC, (c, x, y) =>
        c.multiplyScalar(0.9 + 0.1 * smooth((y - 0.24) / 0.2))
      ),
      paint(new THREE.TorusGeometry(0.262, 0.011, 5, 24).rotateX(PI / 2).rotateX(0.2).translate(0, 0.237, 0), blend(capC, 0xffffff, 0.5)),
      paint(new THREE.CylinderGeometry(0.19, 0.19, 0.016, 16, 1, false, PI / 2, PI).scale(1, 1, 0.82).rotateX(-0.22).translate(0, 0.283, -0.2), blend(capC, 0x7a3b00, 0.14)),
      paint(sph(0.026, 8, 6).translate(0, 0.466, 0.047), 0xfff1c9)
    );
  }
  head.add(mesh(headParts));

  // 눈: 위쪽 가장자리를 축으로 접혀 깜박인다
  const eyeAt = (x) => [
    paint(stick(ball(0.041, 0.05, 0.012, 12, 8), x, EYE_Y, 0.001), white),
    paint(stick(ball(0.029, 0.035, 0.008, 10, 8).translate(0, -0.004, -0.008), x, EYE_Y, 0.001), 0x1b2233),
    paint(stick(ball(0.0095, 0.0095, 0.004, 6, 5).translate(0.011, 0.014, -0.016), x, EYE_Y, 0.001), white),
  ];
  const eyes = mesh([...eyeAt(-0.085), ...eyeAt(0.085)].map((g) => g.translate(0, -EYE_TOP, 0)), false);
  eyes.position.y = EYE_TOP;
  head.add(eyes);

  let ring = null;
  if (player) {
    // 내 캐릭터 발밑 링 (높이는 매 프레임 발밑 타일 윗면에 맞춘다)
    ring = new THREE.Mesh(
      new THREE.RingGeometry(0.5, 0.62, 48),
      new THREE.MeshBasicMaterial({ color: 0x236856, transparent: true, opacity: 0.8, depthWrite: false })
    );
    ring.rotation.x = -PI / 2;
    ring.renderOrder = 3;
    group.add(ring);
  }

  group.scale.setScalar(scale);
  const rig = {
    root, hips, upper, torso, head, eyes, shadow,
    armL: AL.arm, armR: AR.arm, elbowL: AL.elbow, elbowR: AR.elbow,
    legL: L.leg, legR: R.leg, kneeL: L.knee, kneeR: R.knee,
    k: 0, w: 0, seed: sd, scale,
    lanternMount: [0.15, -0.01, 0.272], // 배낭 뒤 오른쪽 모서리 (upper 기준)
  };
  return {
    group,
    parts: { leftArm: AL.arm, rightArm: AR.arm, leftLeg: L.leg, rightLeg: R.leg, body: torso, head, ring, rig },
  };
}

// 달리기(무릎·팔꿈치가 접히고 몸이 앞으로 기운다) ↔ 서 있기(숨·두리번·깜박임)를 부드럽게 오간다.
// opts: { ground(발밑 땅 높이, 세계 단위), hop(모임이 뛰어오른 높이), wave(손 흔들기) }
export function poseRichCharacter(rig, t, moving, opts) {
  rig.k += ((moving ? 1 : 0) - rig.k) * 0.2;
  const k = rig.k;
  const idle = 1 - k;
  const ph = t * 11;
  const s = Math.sin(ph);
  const sd = rig.seed * 1.618;
  const br = Math.sin(t * 2.4 + sd);
  const sway = Math.sin(t * 0.8 + sd);

  if (opts && opts.ground != null) rig.root.position.y += (opts.ground / rig.scale - rig.root.position.y) * 0.3;
  const hop = ((opts && opts.hop) || 0) / rig.scale;
  rig.shadow.position.y = rig.root.position.y + 0.012 - hop;
  rig.shadow.scale.setScalar(1 - Math.min(0.3, hop * 2.5));

  // 다리: 앞으로 나오는 다리는 무릎을 접고, 딛는 다리는 편다
  const A = 0.8 * k;
  const flexL = smooth(-Math.cos(ph + 0.45));
  const flexR = smooth(Math.cos(ph + 0.45));
  rig.legL.rotation.x = 0.14 * k - A * s;
  rig.legR.rotation.x = 0.14 * k + A * s;
  rig.kneeL.rotation.x = -(0.12 * k + 1.3 * k * flexL) - 0.03 * idle;
  rig.kneeR.rotation.x = -(0.12 * k + 1.3 * k * flexR) - 0.03 * idle;

  // 골반과 어깨는 서로 반대로 돈다
  rig.hips.rotation.y = 0.1 * s * k;
  rig.hips.rotation.z = 0.04 * s * k + 0.014 * sway * idle;
  rig.hips.position.x = 0.006 * sway * idle;
  rig.hips.position.y = HIP_Y - 0.012 * k;
  rig.upper.rotation.y = -0.22 * s * k;
  rig.upper.rotation.x = -0.2 * k + 0.01 * br * idle;
  rig.upper.rotation.z = -0.03 * s * k - 0.014 * sway * idle;
  rig.torso.scale.set(1 + 0.008 * br * idle, 1 + 0.012 * br * idle, 1 + 0.02 * br * idle);

  // 머리: 달릴 때는 앞을 보고, 서 있을 때는 천천히 둘러본다
  const look = Math.sin(t * 0.43 + sd) * 0.2 + Math.sin(t * 0.17 + sd * 2.3) * 0.12;
  rig.w += ((opts && opts.wave ? 1 : 0) - rig.w) * 0.12;
  const w = rig.w * idle;
  rig.head.rotation.y = 0.12 * s * k + look * idle * (1 - w);
  rig.head.rotation.x = 0.15 * k + (0.03 * Math.sin(t * 0.6 + sd) - 0.03) * idle;
  rig.head.rotation.z = 0.04 * Math.sin(t * 0.31 + sd) * idle + 0.07 * w;
  rig.head.position.y = 0.485 + 0.005 * br * idle;

  // 팔: 다리와 엇갈려 흔들고, 달릴 때는 팔꿈치를 굽힌다
  const B = 0.9 * k;
  const hang = 0.05 * Math.sin(t * 1.3 + sd) * idle;
  const out = (0.09 + 0.012 * br) * idle + 0.14 * k;
  rig.armL.rotation.x = B * s + hang;
  rig.armL.rotation.z = -out;
  rig.elbowL.rotation.x = 0.16 * idle + k * (1.3 + 0.3 * s);
  rig.armR.rotation.x = lerp(-B * s - hang, 0, w);
  rig.armR.rotation.z = lerp(out, 2.5, w);
  rig.elbowR.rotation.x = lerp(0.16 * idle + k * (1.3 - 0.3 * s), 0.1, w);
  rig.elbowR.rotation.z = w * (0.5 + 0.45 * Math.sin(t * 9));
  rig.armL.position.y = rig.armR.position.y = 0.325 + 0.004 * br * idle;

  // 깜박임
  const bt = (t + sd * 3.1) % 3.7;
  rig.eyes.scale.y = bt < 0.14 ? Math.max(0.08, Math.abs(bt - 0.07) / 0.07) : 1;
}

// ── 분수 ────────────────────────────────────────────────────────────────────
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let x = Math.imul(a ^ (a >>> 15), a | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

function canvasTexture(size, draw, repeat) {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  draw(canvas.getContext("2d"), size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  if (repeat) tex.repeat.set(repeat[0], repeat[1]);
  return tex;
}

// 돌: 잔 얼룩 + 돌덩이 이음매
function drawStone(ctx, S) {
  const rnd = seeded(71);
  ctx.fillStyle = "#ece7dc";
  ctx.fillRect(0, 0, S, S);
  for (let i = 0; i < 26; i += 1) {
    const x = rnd() * S;
    const y = rnd() * S;
    const r = 24 + rnd() * 50;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    const dark = rnd() < 0.55;
    g.addColorStop(0, dark ? "rgba(120,110,95,0.16)" : "rgba(255,255,250,0.2)");
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }
  for (let i = 0; i < 1500; i += 1) {
    ctx.fillStyle = rnd() < 0.5 ? `rgba(90,82,70,${0.05 + rnd() * 0.12})` : `rgba(255,255,255,${0.06 + rnd() * 0.14})`;
    ctx.fillRect(rnd() * S, rnd() * S, 1 + rnd() * 2, 1 + rnd() * 2);
  }
  const joint = (x0, y0, x1, y1) => {
    ctx.strokeStyle = "rgba(70,62,52,0.34)";
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
    ctx.strokeStyle = "rgba(255,255,255,0.3)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x0 + 1.6, y0 + 1.6);
    ctx.lineTo(x1 + 1.6, y1 + 1.6);
    ctx.stroke();
  };
  const h = S / 2;
  joint(0, 1, S, 1);
  joint(0, h, S, h);
  joint(1, 0, 1, h);
  joint(h, 0, h, h);
  joint(S / 4, h, S / 4, S);
  joint((S * 3) / 4, h, (S * 3) / 4, S);
}

// 수반 바닥: 푸른 모자이크 타일
function drawMosaic(ctx, S) {
  const rnd = seeded(912);
  const n = 8;
  const w = S / n;
  const tones = ["#2f8fb5", "#3aa3c6", "#2a7ea6", "#4bb4d2", "#277399", "#3698bd"];
  for (let i = 0; i < n; i += 1) {
    for (let j = 0; j < n; j += 1) {
      ctx.fillStyle = tones[Math.floor(rnd() * tones.length)];
      ctx.fillRect(i * w, j * w, w, w);
    }
  }
  ctx.strokeStyle = "rgba(205,236,244,0.55)";
  ctx.lineWidth = 1.5;
  for (let i = 0; i <= n; i += 1) {
    ctx.beginPath();
    ctx.moveTo(i * w, 0);
    ctx.lineTo(i * w, S);
    ctx.moveTo(0, i * w);
    ctx.lineTo(S, i * w);
    ctx.stroke();
  }
}

// 물결 무늬: 옅은 바탕에 밝은 그물 (이어 붙여도 끊기지 않게 가장자리를 넘는 것은 한 번 더 그린다)
function drawCaustic(seed) {
  return (ctx, S) => {
    const rnd = seeded(seed);
    ctx.fillStyle = "#c4e6f3";
    ctx.fillRect(0, 0, S, S);
    ctx.lineCap = "round";
    for (let i = 0; i < 46; i += 1) {
      const x = rnd() * S;
      const y = rnd() * S;
      const r = 12 + rnd() * 26;
      const a0 = rnd() * PI * 2;
      const len = 1.6 + rnd() * 3.2;
      ctx.strokeStyle = `rgba(255,255,255,${0.35 + rnd() * 0.5})`;
      ctx.lineWidth = 1.5 + rnd() * 2.5;
      for (const ox of [-S, 0, S]) {
        for (const oy of [-S, 0, S]) {
          ctx.beginPath();
          ctx.ellipse(x + ox, y + oy, r, r * (0.55 + rnd() * 0.1), a0, 0, len);
          ctx.stroke();
        }
      }
    }
  };
}

// 떨어지는 물줄기: 세로 줄무늬 (위아래로 이어진다)
function drawStreaks(ctx, S) {
  const rnd = seeded(404);
  ctx.clearRect(0, 0, S, S);
  for (let i = 0; i < 22; i += 1) {
    const x = rnd() * S;
    const w = 3 + rnd() * 9;
    let y = rnd() * S;
    for (let n = 0; n < 4; n += 1) {
      const len = 40 + rnd() * 90;
      const alpha = 0.45 + rnd() * 0.5;
      for (const oy of [-S, 0, S]) {
        const g = ctx.createLinearGradient(0, y + oy, 0, y + oy + len);
        g.addColorStop(0, "rgba(255,255,255,0)");
        g.addColorStop(0.3, `rgba(255,255,255,${alpha})`);
        g.addColorStop(0.7, `rgba(255,255,255,${alpha})`);
        g.addColorStop(1, "rgba(255,255,255,0)");
        ctx.fillStyle = g;
        for (const ox of [-S, 0, S]) ctx.fillRect(x + ox - w / 2, y + oy, w, len);
      }
      y = (y + len + rnd() * 50) % S;
    }
  }
}

function drawRing(ctx, S) {
  const g = ctx.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  g.addColorStop(0, "rgba(255,255,255,0)");
  g.addColorStop(0.58, "rgba(255,255,255,0)");
  g.addColorStop(0.75, "rgba(255,255,255,0.95)");
  g.addColorStop(0.88, "rgba(255,255,255,0.25)");
  g.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S, S);
}

function drawDot(ctx, S) {
  const g = ctx.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  g.addColorStop(0, "rgba(255,255,255,1)");
  g.addColorStop(0.3, "rgba(255,255,255,0.6)");
  g.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S, S);
}

// 광장 분수 (뒤에서 보기 전용). groundY = 광장 바닥 높이.
// 돌려주는 것: orb(꼭대기 물방울), update(t), setFade(alpha, see) — 시야를 가릴 때 비쳐 보이게,
//             shape — 가림 판정에 쓰는 치수, dispose()
export function buildRichFountain(scene, groundY) {
  const group = new THREE.Group();
  group.position.y = groundY;
  const stoneTex = canvasTexture(256, drawStone, [10, 2]);
  const mosaicTex = canvasTexture(256, drawMosaic, [5, 5]);
  const causticA = canvasTexture(256, drawCaustic(31), [2.4, 2.4]);
  const causticB = canvasTexture(256, drawCaustic(77), [3.1, 3.1]);
  const streakTex = canvasTexture(256, drawStreaks, [3, 1]);
  const ringTex = canvasTexture(128, drawRing);
  const dotTex = canvasTexture(64, drawDot);
  const textures = [stoneTex, mosaicTex, causticA, causticB, streakTex, ringTex, dotTex];

  const lathe = (pts, seg) => new THREE.LatheGeometry(pts.map(([r, y]) => new THREE.Vector2(r, y)), seg);
  const base = toColor(0xdbd2bf);
  const low = (c, x, y) => c.multiplyScalar(0.8 + 0.2 * smooth(y / 0.5)); // 바닥 쪽은 조금 짙게
  const wet = blend(base, 0x6fa9b8, 0.4);

  const stoneMat = new THREE.MeshStandardMaterial({ vertexColors: true, map: stoneTex, roughness: 0.88, metalness: 0 });
  const stone = new THREE.Mesh(
    mergeGeometries([
      paint(new THREE.CylinderGeometry(1.93, 1.97, 0.1, 40).translate(0, 0.05, 0), 0xbdb4a0),
      // 아래 수반: 바깥벽 → 테두리 → 안쪽 벽
      paint(
        lathe([[1.74, 0.09], [1.8, 0.16], [1.81, 0.3], [1.76, 0.44], [1.7, 0.52], [1.76, 0.58], [1.83, 0.63], [1.83, 0.68], [1.78, 0.71], [1.6, 0.71], [1.55, 0.68], [1.52, 0.6], [1.5, 0.3]], 40),
        base,
        low
      ),
      paint(lathe([[0.42, 0.3], [0.44, 0.42], [0.36, 0.5], [0.24, 0.62], [0.19, 0.9], [0.17, 1.2], [0.2, 1.3], [0.3, 1.36], [0.34, 1.4]], 16), 0xd2c9b5, (c, x, y) =>
        c.lerp(wet, 0.6 * smooth((0.75 - y) / 0.2))
      ),
      // 위 수반
      paint(lathe([[0.3, 1.38], [0.5, 1.42], [0.68, 1.5], [0.76, 1.6], [0.78, 1.66], [0.74, 1.69], [0.68, 1.68], [0.62, 1.62], [0.4, 1.56], [0.001, 1.54]], 28), base),
      paint(lathe([[0.1, 1.54], [0.12, 1.7], [0.07, 1.78], [0.09, 1.84], [0.05, 1.9]], 10), 0xd2c9b5),
    ]),
    stoneMat
  );
  stone.castShadow = true;
  stone.receiveShadow = true;

  const floorMat = new THREE.MeshStandardMaterial({ map: mosaicTex, roughness: 0.5, emissive: new THREE.Color(0x0f4c6b), emissiveIntensity: 0.3 });
  const floor = new THREE.Mesh(new THREE.CircleGeometry(1.51, 40).rotateX(-PI / 2).translate(0, 0.32, 0), floorMat);

  const waterOpts = { color: 0x7fd8f4, roughness: 0.12, metalness: 0.05, transparent: true, emissive: new THREE.Color(0x1f86b8), emissiveIntensity: 0.32, depthWrite: false };
  const waterMat = new THREE.MeshStandardMaterial({ ...waterOpts, map: causticA, opacity: 0.74 });
  const shimmerMat = new THREE.MeshStandardMaterial({ ...waterOpts, map: causticB, opacity: 0.3 });
  const water = new THREE.Mesh(
    mergeGeometries([
      new THREE.CircleGeometry(1.535, 48).rotateX(-PI / 2).translate(0, 0.6, 0),
      new THREE.CircleGeometry(0.67, 28).rotateX(-PI / 2).translate(0, 1.66, 0),
      new THREE.TorusGeometry(0.772, 0.022, 6, 28).rotateX(PI / 2).translate(0, 1.684, 0), // 위 수반 테두리를 넘치는 물
    ]),
    waterMat
  );
  const shimmer = new THREE.Mesh(new THREE.CircleGeometry(1.53, 40).rotateX(-PI / 2), shimmerMat);
  shimmer.position.y = 0.612;

  const streakMat = new THREE.MeshStandardMaterial({
    color: 0xffffff, map: streakTex, transparent: true, opacity: 0.72, roughness: 0.2,
    emissive: new THREE.Color(0x9fd8f0), emissiveIntensity: 0.4, side: THREE.DoubleSide, depthWrite: false,
  });
  const falls = new THREE.Mesh(
    mergeGeometries([
      new THREE.CylinderGeometry(0.775, 0.84, 1.07, 28, 1, true).translate(0, 1.135, 0),
      new THREE.CylinderGeometry(0.028, 0.05, 0.3, 8, 1, true).translate(0, 2.04, 0), // 가운데 솟는 물
    ]),
    streakMat
  );

  const ringMat = (opacity) =>
    new THREE.MeshStandardMaterial({ color: 0xffffff, map: ringTex, transparent: true, opacity, roughness: 0.3, emissive: new THREE.Color(0xbfe9fa), emissiveIntensity: 0.3, depthWrite: false });
  const flat = () => new THREE.PlaneGeometry(2, 2).rotateX(-PI / 2);
  const foam = new THREE.Mesh(flat(), ringMat(0.6));
  foam.position.y = 0.618;
  foam.scale.setScalar(1.14); // 고리 반지름 ≈ 0.86 (물줄기가 닿는 자리)
  const ripples = [0, 1, 2].map((i) => {
    const m = new THREE.Mesh(flat(), ringMat(0));
    m.position.y = 0.622 + i * 0.002;
    return m;
  });

  const orbMat = new THREE.MeshStandardMaterial({ color: 0xcdf2ff, roughness: 0.08, transparent: true, opacity: 0.92, emissive: new THREE.Color(0x5cc8f0), emissiveIntensity: 0.7 });
  const orb = new THREE.Mesh(sph(0.12, 14, 10), orbMat);
  const ORB_Y = 2.2;
  orb.position.y = ORB_Y;
  const glowMat = new THREE.SpriteMaterial({ map: dotTex, color: 0xbfeaff, transparent: true, opacity: 0.2, depthWrite: false, blending: THREE.AdditiveBlending });
  const glow = new THREE.Sprite(glowMat);
  glow.scale.set(1.5, 1.5, 1);
  glow.position.y = ORB_Y;

  // 물방울: 꼭대기에서 튀어 위 수반으로, 아래 수면에서 튀는 물보라
  const N = 44;
  const TOP = 16;
  const rnd = seeded(5);
  const drops = Array.from({ length: N }, () => ({ a: rnd(), b: rnd(), c: rnd() }));
  const dropPos = new Float32Array(N * 3);
  const dropGeo = new THREE.BufferGeometry();
  dropGeo.setAttribute("position", new THREE.BufferAttribute(dropPos, 3));
  dropGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 1.2, 0), 2.6);
  const dropMat = new THREE.PointsMaterial({ map: dotTex, color: 0xeafaff, size: 0.075, sizeAttenuation: true, transparent: true, opacity: 0.9, depthWrite: false });
  const spray = new THREE.Points(dropGeo, dropMat);

  group.add(stone, floor, water, shimmer, falls, foam, ...ripples, orb, glow, spray);
  scene.add(group);

  const solids = [stoneMat, floorMat];
  const clears = [
    [waterMat, 0.74], [shimmerMat, 0.3], [streakMat, 0.72], [foam.material, 0.6], [orbMat, 0.92], [glowMat, 0.2], [dropMat, 0.9],
  ];
  let fade = 1;
  let seeThrough = false;

  const update = (t) => {
    causticA.offset.set(t * 0.012, t * 0.008);
    causticB.offset.set(-t * 0.016, t * 0.011);
    shimmer.rotation.y = t * 0.05;
    streakTex.offset.y = t * 1.25;
    foam.rotation.y = -t * 0.35;
    foam.material.opacity = (0.5 + 0.12 * Math.sin(t * 5.1)) * fade;
    ripples.forEach((m, i) => {
      const p = (t * 0.32 + i / 3) % 1;
      m.scale.setScalar(1.2 + 0.82 * p); // 고리 반지름 0.9 → 1.5 (수반 벽)
      m.material.opacity = 0.42 * (1 - p) * smooth(p * 6) * fade;
    });
    orb.position.y = ORB_Y + Math.sin(t * 2.2) * 0.05;
    orb.scale.setScalar(1 + Math.sin(t * 5.3) * 0.06);
    glow.position.y = orb.position.y;
    for (let i = 0; i < N; i += 1) {
      const d = drops[i];
      const ang = d.c * PI * 2 + i;
      let r;
      let y;
      if (i < TOP) {
        const p = (t * (0.85 + d.a * 0.5) + d.b) % 1;
        r = (0.2 + d.a * 0.36) * p;
        y = ORB_Y + 0.5 * p - 1.2 * p * p;
        if (y < 1.68) y = -9; // 위 수반 물에 닿으면 사라진다
      } else {
        const p = (t * (1.25 + d.a) + d.b) % 1;
        r = 0.84 + (d.a - 0.5) * 0.14 + 0.16 * p * (d.b - 0.4);
        y = 0.62 + (0.16 + 0.22 * d.a) * 4 * p * (1 - p);
      }
      dropPos[i * 3] = Math.sin(ang) * r;
      dropPos[i * 3 + 1] = y;
      dropPos[i * 3 + 2] = Math.cos(ang) * r;
    }
    dropGeo.attributes.position.needsUpdate = true;
  };

  const setFade = (alpha, see) => {
    fade = alpha;
    if (see !== seeThrough) {
      seeThrough = see;
      solids.forEach((m) => {
        m.transparent = see;
        m.depthWrite = !see;
        m.needsUpdate = true;
      });
    }
    solids.forEach((m) => {
      m.opacity = alpha;
    });
    clears.forEach(([m, o]) => {
      m.opacity = o * alpha;
    });
  };

  update(0);
  return {
    orb,
    update,
    setFade,
    // 가림 판정 치수(세계 높이): 가운데 기둥·위 수반·물줄기 / 아래 수반
    shape: { core: 1.12, top: groundY + 2.45, basin: 2.15, rim: 0.62 },
    dispose: () => textures.forEach((tex) => tex.dispose()),
  };
}
