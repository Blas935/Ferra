import * as THREE from './vendor/three.module.min.js';

const stage = document.querySelector('#stage');
const message = document.querySelector('#message');
const play = document.querySelector('#play');
const replay = document.querySelector('#replay');

const playIcon = document.querySelector('#play-icon');
const motion = matchMedia('(prefers-reduced-motion: reduce)');

const DURATION = 12;
const TAU = 2 * Math.PI;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
const clamp = (value) => Math.min(1, Math.max(0, value));
const mix = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, value) => {
  const t = clamp((value - a) / (b - a));
  return t * t * (3 - 2 * t);
};
const v = (x, y, z) => new THREE.Vector3(x, y, z);

function randomFrom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}
const random = randomFrom(577231);
const range = (a, b) => mix(a, b, random());

function material(color, roughness, metalness = 0, grain = 0.28) {
  const surface = new THREE.MeshStandardMaterial({
    color, roughness, metalness, side: THREE.DoubleSide, vertexColors: true,
  });
  surface.onBeforeCompile = (shader) => {
    shader.vertexShader = 'varying vec3 grainPosition;\n' + shader.vertexShader;
    shader.vertexShader = shader.vertexShader.replace('#include <begin_vertex>',
      '#include <begin_vertex>\ngrainPosition = position;');
    shader.fragmentShader = 'varying vec3 grainPosition;\n' + shader.fragmentShader;
    shader.fragmentShader = shader.fragmentShader.replace('#include <color_fragment>', `
      #include <color_fragment>
      vec3 cell = floor(grainPosition * 620.0);
      float speck = fract(sin(dot(cell, vec3(12.9898, 78.233, 41.31))) * 43758.5453);
      float contrast = ${grain.toFixed(3)};
      diffuseColor.rgb *= 1.0 - contrast * 0.52 + contrast * speck;
    `);
  };
  surface.customProgramCacheKey = () => `grain-${grain}`;
  return surface;
}

const roseMaterial = material(0xffffff, 0.87, 0, 0.48);
const foliage = material(0xffffff, 0.67, 0, 0.42);
const satin = material(0xffffff, 0.38, 0.24, 0.24);

function solidColor(geometry, color) {
  const tint = new THREE.Color(color);
  const colors = [];
  for (let i = 0; i < geometry.attributes.position.count; i++) {
    colors.push(tint.r, tint.g, tint.b);
  }
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  return geometry;
}

function surfaceGrid(along, across, sample, tint) {
  const positions = [], colors = [], indices = [];
  for (let i = 0; i <= along; i++) {
    const t = i / along;
    for (let j = 0; j <= across; j++) {
      const s = j / across * 2 - 1;
      const point = sample(t, s);
      const color = tint(t, s);
      positions.push(point.x, point.y, point.z);
      colors.push(color.r, color.g, color.b);
      if (i && j) {
        const a = i * (across + 1) + j;
        const b = a - across - 1;
        indices.push(a, a - 1, b, a - 1, b - 1, b);
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

function pointCloud(records, { assemble = false, opacity = 1, size = 1 } = {}) {
  const positions = [], colors = [], sizes = [], births = [], scatter = [];
  for (const { point, color, scale, birth = 0, offset = v(0, 0, 0) } of records) {
    positions.push(point.x, point.y, point.z);
    colors.push(color.r, color.g, color.b);
    sizes.push(scale);
    births.push(birth);
    scatter.push(offset.x, offset.y, offset.z);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('tint', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setAttribute('diameter', new THREE.Float32BufferAttribute(sizes, 1));
  geometry.setAttribute('birth', new THREE.Float32BufferAttribute(births, 1));
  geometry.setAttribute('scatter', new THREE.Float32BufferAttribute(scatter, 3));

  const points = new THREE.Points(geometry, new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      time: { value: 0 }, ratio: { value: Math.min(devicePixelRatio, 1.75) },
      opacity: { value: opacity }, size: { value: size }, assemble: { value: Number(assemble) },
    },
    vertexShader: `
      attribute vec3 tint;
      attribute float diameter;
      attribute float birth;
      attribute vec3 scatter;
      uniform float time, ratio, size, assemble;
      varying vec3 pointColor;
      varying float pointAlpha;
      void main() {
        float age = time - birth;
        float arrived = smoothstep(0.0, 0.62, age);
        vec3 pos = position + scatter * (1.0 - arrived) * assemble;
        vec4 view = modelViewMatrix * vec4(pos, 1.0);
        gl_Position = projectionMatrix * view;
        gl_PointSize = clamp(diameter * size * ratio * 13.5 / -view.z, 0.65, 7.0);
        pointAlpha = mix(1.0, smoothstep(0.0, 0.18, age), assemble);
        pointColor = tint;
      }
    `,
    fragmentShader: `
      uniform float opacity;
      varying vec3 pointColor;
      varying float pointAlpha;
      void main() {
        float radius = length(gl_PointCoord - 0.5);
        float alpha = (1.0 - smoothstep(0.15, 0.5, radius)) * opacity * pointAlpha;
        if (alpha < 0.012) discard;
        gl_FragColor = vec4(pointColor, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  }));
  points.frustumCulled = false;
  return points;
}

function stemCurve(x, y, z, lean) {
  return new THREE.CubicBezierCurve3(
    v(lean, -3.08 + range(-0.32, 0.20), range(-0.18, 0.16)),
    v(-0.42 * x, -1.72, range(-0.18, 0.15)),
    v(x * 0.70 + range(-0.42, 0.42), y * 0.21 + 0.64, z - 0.30),
    v(x, y, z),
  );
}

function makeLeaf(stem, at, direction, length) {
  const origin = stem.getPoint(at);
  const leaf = new THREE.Group();
  leaf.position.copy(origin);
  leaf.rotation.set(range(-0.54, 0.46), range(-0.46, 0.46), direction);
  const midrib = (t) => v(t * length, 0.36 * t * t * length, 0.18 * Math.sin(Math.PI * t));
  const sample = (t, s) => {
    const point = midrib(t);
    const width = Math.pow(Math.sin(Math.PI * t), 0.75) * length * 0.16;
    point.y += s * width * (1 + 0.10 * Math.sin(t * 39 + s));
    point.z += width * (0.34 * Math.abs(s) + 0.12 * Math.sin(43 * t) * s * s);
    return point;
  };
  const leafColor = new THREE.Color(0x315d22);
  const tipColor = new THREE.Color(0x718044);
  leaf.add(new THREE.Mesh(surfaceGrid(24, 8, sample, (t, s) =>
    leafColor.clone().lerp(tipColor, 0.47 * t + 0.12 * Math.cos(s * 2 + t * 28))), foliage));
  const vein = new THREE.CatmullRomCurve3(Array.from({ length: 8 }, (_, i) => {
    const point = midrib(i / 7);
    point.z += 0.008;
    return point;
  }));
  leaf.add(new THREE.Mesh(solidColor(new THREE.TubeGeometry(vein, 15, 0.007, 5, false), 0x657c3b), foliage));
  return leaf;
}

function makeStem(root, curve, index, lean) {
  const hue = new THREE.Color().setHSL(range(0.21, 0.28), range(0.29, 0.50), range(0.23, 0.35));
  const segments = 56;
  const sides = 7;
  const geometry = solidColor(new THREE.TubeGeometry(curve, segments, range(0.016, 0.025), sides, false), hue);
  const stem = new THREE.Mesh(geometry, foliage);
  root.add(stem);

  const records = Array.from({ length: 720 }, () => {
    const t = random();
    const point = curve.getPoint(t);
    const angle = range(0, TAU);
    point.x += Math.cos(angle) * range(0.022, 0.047);
    point.z += Math.sin(angle) * range(0.022, 0.047);
    const offset = v(range(-0.90, 0.90), -0.15 - t * range(0.65, 1.8), range(-0.34, 0.38));
    const birth = 0.08 + 3.28 * t + index * 0.022 + range(-0.10, 0.12);
    return { point, color: hue.clone().multiplyScalar(range(0.74, 1.42)), scale: range(0.65, 1.7), birth, offset };
  });
  const dust = pointCloud(records, { assemble: true, opacity: 0.83 });
  root.add(dust);

  const leaves = [0.43 + range(0, 0.19), 0.66 + range(0, 0.12)].map((at, i) => {
    const side = (lean > 0) !== (i === 1);
    const leaf = makeLeaf(curve, at, side ? range(-0.04, 0.71) : range(2.28, 3.08), range(0.49, 0.93));
    root.add(leaf);
    return { leaf, at };
  });

  return (time) => {
    const growth = clamp((time - 0.20 - index * 0.022) / 3.75);
    geometry.setDrawRange(0, Math.floor(growth * segments) * sides * 6);
    dust.material.uniforms.time.value = time;
    for (const { leaf, at } of leaves) {
      const grow = smooth(at, at + 0.20, growth);
      leaf.visible = grow > 0.002;
      leaf.scale.setScalar(grow);
    }
  };
}

function makeRosePetal(head, angle, rim, width, height, layer, colors) {
  const { velvet, red, rimColor } = colors;
  const asymmetry = range(-0.12, 0.12);
  const curl = range(0.035, 0.16);
  const wave = range(0, TAU);
  const sample = (t, s) => {
    const spread = Math.pow(Math.sin(t * 2.18), 0.64);
    const edge = s * s;
    const x = width * s * spread * (1 + asymmetry * s + 0.07 * Math.sin(t * 13 + wave));
    const y = rim * (0.14 + t * (0.86 - 0.25 * edge * t)) + 0.041 * s * t * t;
    const z = -0.13 + height * Math.sin(t * 1.90) + 0.105 * edge * t
      - curl * Math.pow(t, 5) * (1 - edge * 0.42)
      + 0.028 * Math.sin(s * 5 + wave) * Math.pow(t, 4);
    return v(x, y, z);
  };
  const tint = (t, s) => {
    const vein = 0.035 * Math.cos(21 * s + 4 * t);
    return velvet.clone().lerp(red, clamp(0.22 + 0.65 * t + 0.13 * s * s + vein))
      .lerp(rimColor, 0.36 * smooth(0.76, 1, t) * (0.58 + 0.42 * Math.cos(5 * s)));
  };
  const radial = new THREE.Group();
  radial.rotation.z = angle;
  head.add(radial);

  const geometry = surfaceGrid(17, 12, sample, tint);
  const blade = new THREE.Mesh(geometry, roseMaterial);
  radial.add(blade);
  const records = Array.from({ length: 145 }, () => {
    const t = range(0.08, 1);
    const s = range(-1, 1);
    const point = sample(t, s);
    point.z += range(0.001, 0.013);
    return { point, color: tint(t, s).multiplyScalar(range(0.28, 1.34)), scale: range(0.63, 1.39) };
  });
  radial.add(pointCloud(records, { opacity: 0.56 }));
  const lag = layer * 0.15 + range(0, 0.48);
  const skew = range(-0.11, 0.11);
  return (elapsed) => {
    const open = smooth(lag, lag + 1.10, elapsed);
    radial.visible = open > 0.001;
    radial.scale.set(mix(0.22, 1, open), mix(0.15, 1, open), mix(0.54, 1, open));
    radial.position.z = (1 - open) * 0.07;
    radial.rotation.x = mix(0.76, skew, open);
    radial.rotation.z = angle + (1 - open) * 0.40;
  };
}

function makeRose(root, curve, spec, index) {
  const [, , , size, tiltX, tiltY, start] = spec;
  const head = new THREE.Group();
  head.position.copy(curve.v3);
  root.add(head);

  const hue = range(0.968, 0.992);
  const colors = {
    velvet: new THREE.Color().setHSL(hue, 0.78, 0.105),
    red: new THREE.Color().setHSL(hue, 0.77, range(0.285, 0.365)),
    rimColor: new THREE.Color().setHSL(hue + 0.022, 0.69, range(0.48, 0.58)),
  };
  const bud = new THREE.Mesh(solidColor(new THREE.SphereGeometry(0.215, 22, 14), colors.velvet), roseMaterial);
  bud.scale.set(0.75, 0.78, 1.45);
  bud.position.z = 0.075;
  head.add(bud);

  const calyxColor = new THREE.Color(0x355c2c);
  const calyx = new THREE.Mesh(solidColor(new THREE.SphereGeometry(0.20, 18, 12), calyxColor), foliage);
  calyx.scale.z = 0.93;
  calyx.position.z = -0.11;
  head.add(calyx);
  for (let i = 0; i < 5; i++) {
    const sepalSize = range(0.25, 0.37);
    const sepal = new THREE.Mesh(surfaceGrid(12, 5, (t, s) =>
      v(s * 0.061 * Math.sin(t * Math.PI), 0.065 + t * sepalSize,
        -0.12 + 0.045 * t * t + 0.062 * s * s * t),
    (t) => calyxColor.clone().multiplyScalar(0.77 + 0.32 * t)), foliage);
    sepal.rotation.z = i * TAU / 5 + index * 0.66;
    head.add(sepal);
  }

  const layers = [
    { count: 7, rim: 0.755, width: 0.35, height: 0.17 },
    { count: 7, rim: 0.635, width: 0.32, height: 0.25 },
    { count: 6, rim: 0.50, width: 0.27, height: 0.32 },
    { count: 5, rim: 0.34, width: 0.22, height: 0.41 },
    { count: 4, rim: 0.195, width: 0.145, height: 0.46 },
  ];
  const initialAngle = range(0, TAU);
  const petals = layers.flatMap(({ count, rim, width, height }, layer) => (
    Array.from({ length: count }, (_, i) => {
      const angle = initialAngle + i * TAU / count + layer * GOLDEN_ANGLE + range(-0.17, 0.17);
      return makeRosePetal(head, angle, rim * range(0.89, 1.11), width * range(0.90, 1.11),
        height * range(0.89, 1.10), layer, colors);
    })
  ));
  return (time, breeze, ambient) => {
    const growth = smooth(3.19 + index * 0.046, 4.07 + index * 0.048, time);
    const bloom = smooth(start, start + 1.82, time);
    head.visible = growth > 0.002;
    head.scale.setScalar(size * mix(0.16, 1, growth));
    bud.scale.set(mix(0.75, 0.38, bloom), mix(0.78, 0.38, bloom), mix(1.45, 0.70, bloom));
    head.rotation.set(
      tiltX + (1 - bloom) * 0.56 + breeze * 0.032 * Math.sin(index * 1.91 + ambient),
      tiltY + breeze * 0.022 * Math.cos(index * 1.48 + ambient),
      0.10 * Math.sin(index * 7) + breeze * 0.019,
    );
    for (const update of petals) update(time - start);
  };
}

function makeBow(root) {
  const knotOrigin = v(0.018, -1.72, 0.19);
  const pieces = [];
  const records = [];
  const shadow = new THREE.Color(0x8e5d24);
  const highlight = new THREE.Color(0xe2bb79);
  const ribbon = new THREE.Group();
  ribbon.position.copy(knotOrigin);
  root.add(ribbon);

  function addRibbon(path, halfWidth, start, skew) {
    const tint = (t, s) => shadow.clone().lerp(highlight,
      clamp(0.72 + 0.23 * Math.sin(7.4 * t + 3.4 * s) - 0.15 * Math.cos(13 * s + t * 3)));
    const sample = (t, s) => {
      const point = path.getPoint(t);
      const tangent = path.getTangent(t);
      const cross = v(-tangent.y, tangent.x, 0).normalize();
      const width = halfWidth(t);
      const twist = skew * Math.sin(t * Math.PI * 1.5) + 0.22 * Math.sin(t * TAU);
      point.addScaledVector(cross, width * s * Math.cos(twist));
      point.z += width * (s * Math.sin(twist) + 0.30 * (1 - s * s) +
        0.14 * Math.cos(8 * t + s * 6) * s * s);
      return point;
    };

    const geometry = surfaceGrid(52, 12, sample, tint);
    ribbon.add(new THREE.Mesh(geometry, satin));
    pieces.push({ geometry, start, indicesPerRow: 72, rows: 52 });
    for (let i = 0; i < 1350; i++) {
      const t = random();
      const s = range(-1, 1);
      const point = sample(t, s).add(knotOrigin);
      point.z += range(0.004, 0.014);
      records.push({
        point, color: tint(t, s).multiplyScalar(range(0.75, 1.47)), scale: range(0.60, 1.51),
        birth: start - 0.23 + 1.11 * t + range(-0.18, 0.12),
        offset: v(range(-1.6, 1.6), range(-0.79, 0.75), range(-0.65, 0.72)),
      });
    }
  }

  addRibbon(new THREE.CatmullRomCurve3([
    v(-0.07, 0, 0.05), v(-0.44, 0.29, 0.12), v(-0.91, 0.39, 0.04),
    v(-1.13, 0.22, -0.13), v(-0.94, 0.018, -0.18), v(-0.46, -0.085, -0.08), v(-0.06, -0.014, 0),
  ]), (t) => 0.05 + 0.155 * Math.sin(Math.PI * t), 8.32, -0.75);
  addRibbon(new THREE.CatmullRomCurve3([
    v(0.07, 0.02, 0.05), v(0.48, 0.28, 0.15), v(0.99, 0.32, 0.13),
    v(1.16, 0.13, -0.035), v(0.94, -0.10, -0.09), v(0.46, -0.135, -0.06), v(0.05, -0.03, 0),
  ]), (t) => 0.05 + 0.158 * Math.sin(Math.PI * t), 8.40, 0.72);
  addRibbon(new THREE.CatmullRomCurve3([
    v(-0.02, -0.03, -0.06), v(-0.32, -0.33, -0.02), v(-0.56, -0.69, 0.14),
    v(-0.61, -1.04, 0.08), v(-0.95, -1.37, -0.15),
  ]), (t) => 0.065 + t * 0.078, 8.52, -0.91);
  addRibbon(new THREE.CatmullRomCurve3([
    v(0.06, -0.055, 0.04), v(0.29, -0.42, 0.11), v(0.60, -0.61, 0.22),
    v(0.85, -0.88, 0.09), v(0.92, -1.14, -0.02),
  ]), (t) => 0.067 + t * 0.066, 8.64, 0.99);

  const knotGeometry = surfaceGrid(28, 18, (t, s) => {
    const angle = TAU * t;
    const height = 0.15 - 0.035 * Math.cos(2 * angle) + 0.017 * Math.sin(5 * angle + s);
    return v(s * 0.183 + 0.04 * Math.sin(angle), Math.cos(angle) * height,
      Math.sin(angle) * 0.165 + 0.045 + 0.032 * Math.cos(s * Math.PI));
  }, (t, s) => shadow.clone().lerp(highlight, 0.59 + 0.34 * Math.cos(s * 7 - t * 5)));
  const knot = new THREE.Mesh(knotGeometry, satin);
  knot.rotation.z = -0.19;
  ribbon.add(knot);

  const dust = pointCloud(records, { assemble: true, opacity: 0.80 });
  root.add(dust);
  return (time) => {
    dust.material.uniforms.time.value = time;
    for (const { geometry, start, indicesPerRow, rows } of pieces) {
      const rowsVisible = Math.floor(smooth(start, start + 1.35, time) * rows);
      geometry.setDrawRange(0, rowsVisible * indicesPerRow);
    }
    const tighten = smooth(8.55, 9.75, time);
    knot.visible = tighten > 0.002;
    knot.scale.setScalar(tighten);
  };
}

function makeAtmosphere(root) {
  const records = Array.from({ length: 210 }, () => ({
    point: v(range(-3.8, 3.8), range(-3.5, 3.6), range(-1.8, 1.6)),
    color: new THREE.Color(0xcbb37c).multiplyScalar(range(0.13, 0.59)),
    scale: range(0.6, 2.5),
    speed: range(0.13, 0.42),
    drift: range(0, TAU),
  }));
  const dust = pointCloud(records);
  root.add(dust);
  const positions = dust.geometry.attributes.position;
  return (time, ambient) => {
    dust.material.uniforms.opacity.value = 0.7 * smooth(9.8, 11.8, time);
    dust.visible = time > 9.8;
    if (!dust.visible) return;
    records.forEach(({ point, speed, drift }, i) => {
      positions.setXYZ(i, point.x + Math.sin(ambient * speed + drift) * 0.25,
        point.y + Math.sin(ambient * speed * 0.64 + drift) * 0.46, point.z);
    });
    positions.needsUpdate = true;
  };
}

const messageWords = message.textContent.trim().split(/\s+/).map((word, index) => {
  const span = document.createElement('span');
  span.textContent = word;
  if (index < 3) span.className = 'greeting';
  return span;
});
message.replaceChildren(...messageWords.flatMap((word, index) => index ? [' ', word] : [word]));

function revealMessage(time) {
  messageWords.forEach((word, index) => {
    const start = mix(2.45, 11.0, index / (messageWords.length - 1));
    word.style.opacity = smooth(start, start + 0.72, time);
  });
}

function startScene() {
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  } catch (exception) {
    revealMessage(DURATION);
    return;
  }
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.75));
  renderer.setClearColor(0x000000);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.13;
  const canvas = renderer.domElement;
  stage.append(canvas);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 60);
  const root = new THREE.Group();
  scene.add(root);
  scene.add(new THREE.HemisphereLight(0xf4f3ff, 0x534131, 1.30));

  function light(color, intensity, x, y, z) {
    const source = new THREE.DirectionalLight(color, intensity);
    source.position.set(x, y, z);
    scene.add(source);
  }
  light(0xffe4ba, 2.18, -4, 6, 5);
  light(0xdce8ff, 0.95, 5, 1, 3);
  light(0xffd690, 1.35, 2, 4, -4);

  // x, y, depth, scale, two facing angles and bloom start, in seconds.
  const layout = [
    [-0.34, 2.94, -0.26, 0.95, -0.24, -0.12, 5.46],
    [1.08, 2.45, -0.45, 1.00, -0.44, 0.31, 4.82],
    [-1.58, 2.30, -0.52, 0.98, -0.24, -0.43, 5.97],
    [2.17, 1.48, -0.03, 0.88, 0.02, 0.53, 5.58],
    [-2.43, 1.15, -0.14, 0.95, 0.12, -0.40, 4.45],
    [0.22, 1.56, 0.56, 1.17, 0.08, 0.10, 4.10],
    [-1.02, 1.15, 0.30, 1.07, 0.21, -0.24, 5.12],
    [1.36, 0.79, 0.61, 0.99, 0.13, 0.15, 5.78],
    [-1.77, 0.18, 0.18, 0.88, 0.43, -0.34, 5.97],
    [0.02, 0.22, 0.96, 1.12, 0.26, -0.12, 4.69],
    [2.02, -0.22, 0.08, 0.84, 0.47, 0.48, 6.06],
  ];
  const stems = [], flowers = [];
  layout.forEach((spec, index) => {
    const [x, y, z] = spec;
    const curve = stemCurve(x, y, z, range(-0.46, 0.37));
    stems.push(makeStem(root, curve, index, x));
    flowers.push(makeRose(root, curve, spec, index));
  });
  const updateBow = makeBow(root);
  const updateAtmosphere = makeAtmosphere(scene);

  function resize() {
    const { clientWidth: width, clientHeight: height } = stage;
    if (!width || !height) return;
    const aspect = width / height;

    const distance = Math.max(13.10, 6.95 / (2 * Math.tan(THREE.MathUtils.degToRad(17.5)) * aspect));
    const centerX = -0.06;
    const centerY = 0.06;
    camera.aspect = aspect;
    camera.position.set(centerX, centerY + 0.12, distance);
    camera.lookAt(centerX, centerY + 0.12, 0);
    camera.updateProjectionMatrix();
    renderer.setSize(width, height, false);
  }

  let time = motion.matches ? DURATION : 0;
  let ambient = 0;
  let playing = !motion.matches;
  let previous;
  let frameId = 0;

  function controls() {
    revealMessage(time);
    play.setAttribute('aria-label', playing ? 'Jeda' : 'Putar');
    playIcon.setAttribute('d', playing ? 'M9 6v12m6-12v12' : 'M9 6l9 6-9 6z');
  }
  function redraw() {
    const breeze = motion.matches ? 0 : smooth(9.5, 12, time);
    root.rotation.y = Math.sin(ambient * 0.47) * breeze * 0.059;
    root.rotation.z = Math.sin(ambient * 0.58) * breeze * 0.016;
    root.position.y = Math.sin(ambient * 0.67) * breeze * 0.042;
    for (const update of stems) update(time);
    for (const update of flowers) update(time, breeze, ambient);
    updateBow(time);
    updateAtmosphere(time, ambient);
    renderer.render(scene, camera);
    controls();
  }

  function frame(now) {
    frameId = 0;
    if (previous !== undefined) {
      const delta = Math.max(0, (now - previous) / 1000);
      time = Math.min(DURATION, time + delta);
      if (!motion.matches) ambient += Math.min(delta, 0.1);
    }
    previous = now;
    if (time === DURATION && motion.matches) playing = false;
    redraw();
    if (playing && !document.hidden) frameId = requestAnimationFrame(frame);
  }

  function refresh() {
    if (frameId) cancelAnimationFrame(frameId);
    frameId = 0;
    previous = undefined;
    redraw();
    if (playing && !document.hidden) frameId = requestAnimationFrame(frame);
  }

  play.addEventListener('click', () => {
    playing = !playing;
    if (playing && motion.matches && time === DURATION) time = 0;
    refresh();
  });
  replay.addEventListener('click', () => {
    time = 0;
    ambient = 0;
    playing = true;
    refresh();
  });
  motion.addEventListener('change', () => {
    if (motion.matches) {
      time = DURATION;
      ambient = 0;
      playing = false;
    }
    refresh();
  });
  document.addEventListener('visibilitychange', refresh);
  canvas.addEventListener('webglcontextlost', (event) => {
    event.preventDefault();
    playing = false;
    if (frameId) cancelAnimationFrame(frameId);
    frameId = 0;
    revealMessage(DURATION);
  });
  canvas.addEventListener('webglcontextrestored', () => {

    refresh();
  });
  new ResizeObserver(() => {
    resize();
    redraw();
  }).observe(stage);
  play.disabled = replay.disabled = false;
  resize();
  refresh();
}

startScene();
