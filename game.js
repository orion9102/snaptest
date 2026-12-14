/* 3D 合并方块 · 2408 —— 核心游戏逻辑
 * 技术栈：Three.js（3D 渲染）+ 自建轻量刚体物理 + Pointer Events 输入
 * 无构建步骤，单文件，静态部署。
 */

/* ==================== 配置 ==================== */
const CONFIG = {
  // 容器半尺寸（立方体容器，-SIZE ~ SIZE）
  containerSize: 5.5,
  // 方块半尺寸
  cubeSize: 0.45,
  // 物理
  gravity: -18.0,
  damping: 0.96,        // 每帧速度衰减（模拟摩擦/空气阻力）
  bounce: 0.0,          // 墙壁反弹系数（完全非弹性，贴墙）
  cubeBounce: 0.0,      // 方块间反弹系数（非弹性）
  impulseStrength: 12.0, // 滑动施加的冲量强度
  spawnHeight: 4.2,     // 新方块出生高度
  // 游戏
  spawnNumbers: [2, 4], // 新方块数字
  spawn4Rate: 0.1,      // 出现 4 的概率
  maxCubes: 32,         // 容器内最大方块数
  // 相机
  cameraRadius: 13,
  cameraElevMin: 0.5,
  cameraElevMax: 1.6,
};

// 数字颜色方案（参考 2048）
const NUMBER_COLORS = {
  2:   { bg: '#eee4da', fg: '#776e65' },
  4:   { bg: '#ede0c8', fg: '#776e65' },
  8:   { bg: '#f2b179', fg: '#ffffff' },
  16:  { bg: '#f59563', fg: '#ffffff' },
  32:  { bg: '#f67c5f', fg: '#ffffff' },
  64:  { bg: '#f65e3b', fg: '#ffffff' },
  128: { bg: '#edcf72', fg: '#ffffff' },
  256: { bg: '#edcc61', fg: '#ffffff' },
  512: { bg: '#edc850', fg: '#ffffff' },
  1024:{ bg: '#edc53f', fg: '#ffffff' },
  2048:{ bg: '#edc22e', fg: '#ffffff' },
  4096:{ bg: '#ffcf40', fg: '#ffffff' },
  8192:{ bg: '#ffcf40', fg: '#ffffff' },
};

function styleFor(number) {
  const key = Math.min(number, 8192);
  return NUMBER_COLORS[key] || NUMBER_COLORS[8192];
}

/* ==================== 全局状态 ==================== */
let scene, camera, renderer, containerMesh;
let cubes = [];               // 物理对象数组 {mesh, body, number, merged}
let score = 0, mergeCount = 0, maxNum = 0, games = 0;
let bestScore = 0, bestNumber = 0;
let gameState = 'menu';       // menu | playing | ended
let settled = true;           // 方块是否静止，可接受下一次输入
let movedThisTurn = false;    // 本轮操作是否尚未生成新方块
let accTime = 0;
let lastTime = null;

// 输入
const pointer = { active: false, startX: 0, startY: 0, x: 0, y: 0 };
let cameraAngle = -Math.PI / 4;
let cameraElev = 1.0;

// UI 引用
const els = {};

/* ==================== Three.js 初始化 ==================== */
function initThree() {
  const wrap = document.getElementById('canvasWrap');
  scene = new THREE.Scene();
  scene.background = new THREE.Color(0xf7f8fb);
  scene.fog = new THREE.Fog(0xf7f8fb, 6, 22);

  camera = new THREE.PerspectiveCamera(45, (wrap.clientWidth || 390) / (wrap.clientHeight || 700), 0.1, 100);

  renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setSize(wrap.clientWidth || 390, wrap.clientHeight || 700);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  wrap.appendChild(renderer.domElement);

  // 光照
  const ambient = new THREE.AmbientLight(0xffffff, 0.7);
  scene.add(ambient);
  const dir = new THREE.DirectionalLight(0xffffff, 0.8);
  dir.position.set(6, 10, 8);
  scene.add(dir);

  // 容器墙壁（六个面，半透明，内侧碰撞）
  const wallMat = new THREE.MeshStandardMaterial({
    color: 0xffffff, transparent: true, opacity: 0.06, side: THREE.BackSide,
  });
  const wallGeo = new THREE.BoxGeometry(CONFIG.containerSize * 2, CONFIG.containerSize * 2, CONFIG.containerSize * 2);
  containerMesh = new THREE.Mesh(wallGeo, wallMat);
  scene.add(containerMesh);

  // 底面稍加深，方便辨别方向
  const floorMat = new THREE.MeshStandardMaterial({ color: 0xe7e9ee });
  const floorGeo2 = new THREE.PlaneGeometry(CONFIG.containerSize * 2, CONFIG.containerSize * 2);
  const floor = new THREE.Mesh(floorGeo2, floorMat);
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -CONFIG.containerSize;
  scene.add(floor);

  updateCamera();
  window.addEventListener('resize', onResize);
}

function onResize() {
  const wrap = document.getElementById('canvasWrap');
  if (!camera || !renderer) return;
  camera.aspect = wrap.clientWidth / (wrap.clientHeight || 1);
  camera.updateProjectionMatrix();
  renderer.setSize(wrap.clientWidth, wrap.clientHeight);
}

function updateCamera() {
  const x = Math.cos(cameraAngle) * Math.cos(cameraElev) * CONFIG.cameraRadius;
  const y = Math.sin(cameraElev) * CONFIG.cameraRadius;
  const z = Math.sin(cameraAngle) * Math.cos(cameraElev) * CONFIG.cameraRadius;
  camera.position.set(x, y, z);
  camera.lookAt(0, 0, 0);
}

/* ==================== 方块（物理 + 渲染） ==================== */
function makeNumberTexture(number) {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size; canvas.height = size;
  const ctx = canvas.getContext('2d');
  const s = styleFor(number);
  // 圆角底色
  ctx.fillStyle = s.bg;
  const r = 34;
  ctx.beginPath();
  ctx.roundRect(0, 0, size, size, r);
  ctx.fill();
  // 数字
  ctx.fillStyle = s.fg;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  const fontSize = number >= 1024 ? 96 : number >= 256 ? 110 : 130;
  ctx.font = `bold ${fontSize}px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif`;
  ctx.fillText(String(number), size / 2, size / 2 + (fontSize * 0.08));
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function spawnCube(number, x, y, z, vx, vy, vz) {
  const meshGeo = new THREE.BoxGeometry(CONFIG.cubeSize * 2, CONFIG.cubeSize * 2, CONFIG.cubeSize * 2);
  const numTex = makeNumberTexture(number);
  const mats = [
    new THREE.MeshStandardMaterial({ map: numTex }), // right
    new THREE.MeshStandardMaterial({ map: numTex }), // left
    new THREE.MeshStandardMaterial({ map: numTex }), // top
    new THREE.MeshStandardMaterial({ map: numTex }), // bottom
    new THREE.MeshStandardMaterial({ map: numTex }), // front
    new THREE.MeshStandardMaterial({ map: numTex }), // back
  ];
  const mesh = new THREE.Mesh(meshGeo, mats);
  mesh.castShadow = true; mesh.receiveShadow = true;
  scene.add(mesh);

  const body = {
    position: new THREE.Vector3(x, y, z),
    velocity: new THREE.Vector3(vx || 0, vy || 0, vz || 0),
    size: CONFIG.cubeSize,
    number,
    merged: false,
    id: Date.now() + Math.random(),
  };
  const obj = { mesh, body };
  cubes.push(obj);
  updateMeshTransform(obj);
  return obj;
}

function updateMeshTransform(obj) {
  const b = obj.body;
  obj.mesh.position.copy(b.position);
  // 数字越大方块微微放大，便于识别
  const scale = 1 + Math.min(Math.log2(Math.max(1, b.number)) / 60, 0.15);
  obj.mesh.scale.setScalar(scale);
}

function removeCube(obj) {
  if (obj.mesh.parent) scene.remove(obj.mesh);
  const i = cubes.indexOf(obj);
  if (i >= 0) cubes.splice(i, 1);
}

/* ==================== 存档 ==================== */
function loadSave() {
  try {
    const raw = localStorage.getItem('cube2408');
    if (raw) {
      const d = JSON.parse(raw);
      bestScore = d.bestScore || 0;
      bestNumber = d.bestNumber || 0;
      games = d.games || 0;
    }
  } catch (e) { /* ignore */ }
  document.getElementById('bestScore').textContent = bestScore;
  document.getElementById('bestNumber').textContent = bestNumber;
  document.getElementById('games').textContent = games;
}

function saveGame() {
  try {
    localStorage.setItem('cube2408', JSON.stringify({
      bestScore: Math.max(bestScore, score),
      bestNumber: Math.max(bestNumber, maxNum),
      games,
    }));
  } catch (e) { /* ignore */ }
  document.getElementById('bestScore').textContent = bestScore;
  document.getElementById('bestNumber').textContent = bestNumber;
}

/* ==================== 游戏流程 ==================== */
function showScreen(id) {
  document.querySelectorAll('.ui-screen').forEach(s => s.classList.remove('active'));
  document.getElementById(id).classList.add('active');
}

function startGame() {
  score = 0; mergeCount = 0; maxNum = 0; games++;
  settled = true;
  cubes.forEach(c => removeCube(c));
  cubes = [];

  // 初始生成 3 个小方块
  for (let i = 0; i < 3; i++) spawnRandom();

  updateHUD();
  const hud = document.getElementById('hud'); if (hud) hud.style.display = 'flex';
  // 画布始终可见，重新测量尺寸
  setTimeout(onResize, 0);
  gameState = 'playing';
  lastTime = null;
  accTime = 0;
  requestAnimationFrame(animate);
}

function spawnRandom() {
  if (cubes.length >= CONFIG.maxCubes) return null;
  const number = Math.random() < CONFIG.spawn4Rate ? 4 : 2;
  // 在上方随机位置，尽量不与已有方块重叠
  let placed = false;
  let x, y, z;
  for (let tryIdx = 0; tryIdx < 40; tryIdx++) {
    x = (Math.random() - 0.5) * CONFIG.containerSize * 1.4;
    y = CONFIG.spawnHeight + Math.random() * 1.5;
    z = (Math.random() - 0.5) * CONFIG.containerSize * 1.4;
    if (!overlapsAny({ position: new THREE.Vector3(x, y, z), size: CONFIG.cubeSize }, null)) {
      placed = true; break;
    }
  }
  if (!placed) return null;
  return spawnCube(number, x, y, z, 0, 0, 0);
}

function overlapsAny(obj, exclude) {
  const b = obj.body || obj;
  for (const c of cubes) {
    if (c === exclude) continue;
    const d = c.body;
    const dx = Math.abs(b.position.x - d.position.x);
    const dy = Math.abs(b.position.y - d.position.y);
    const dz = Math.abs(b.position.z - d.position.z);
    const pad = b.size + d.size;
    if (dx < pad && dy < pad && dz < pad) return true;
  }
  return false;
}

function updateHUD() {
  document.getElementById('score').textContent = score;
  document.getElementById('maxNum').textContent = maxNum;
}

/* ==================== 物理步进 ==================== */
const DT = 1 / 60;

function stepPhysics(inputImpulse) {
  // 重置合并标记，允许新一轮合并
  for (const c of cubes) c.body.merged = false;
  // 1. 若本次有输入冲量，施加到所有方块
  if (inputImpulse) {
    for (const c of cubes) {
      c.body.velocity.x += inputImpulse.x;
      c.body.velocity.y += inputImpulse.y;
      c.body.velocity.z += inputImpulse.z;
    }
    settled = false;
    movedThisTurn = true;
  }

  // 2. 多次子步，提高碰撞稳定性
  const subSteps = 2;
  const subDt = DT / subSteps;
  for (let s = 0; s < subSteps; s++) {
    integrate(subDt);
    resolveWalls();
    resolveCollisions();
    applyDamping();
  }

  // 3. 更新渲染变换
  for (const c of cubes) updateMeshTransform(c);

  // 4. 判定是否静止
  let moving = false;
  for (const c of cubes) {
    const v = c.body.velocity;
    if (v.x * v.x + v.y * v.y + v.z * v.z > 0.002) moving = true;
  }
  const wasSettled = settled;
  settled = !moving;

  // 5. 操作完成后、方块首次静止时生成一个新方块
  if (!wasSettled && settled && movedThisTurn && cubes.length < CONFIG.maxCubes) {
    const spawned = spawnRandom();
    if (spawned) { settled = false; } // 新方块落下，继续模拟
    movedThisTurn = false;
  }
}

function integrate(dt) {
  for (const c of cubes) {
    const b = c.body;
    const onFloor = b.position.y <= -CONFIG.containerSize + CONFIG.cubeSize + 0.02;
    if (!onFloor) {
      b.velocity.y += CONFIG.gravity * dt;
    } else {
      b.velocity.y = 0;
    }
    b.position.x += b.velocity.x * dt;
    b.position.y += b.velocity.y * dt;
    b.position.z += b.velocity.z * dt;
  }
}

function resolveWalls() {
  const S = CONFIG.containerSize - CONFIG.cubeSize;
  for (const c of cubes) {
    const b = c.body;
    if (b.position.x < -S) { b.position.x = -S; b.velocity.x = 0; }
    if (b.position.x >  S) { b.position.x =  S; b.velocity.x = 0; }
    if (b.position.y < -S) { b.position.y = -S; b.velocity.y = 0; }
    if (b.position.y >  S) { b.position.y =  S; b.velocity.y = 0; }
    if (b.position.z < -S) { b.position.z = -S; b.velocity.z = 0; }
    if (b.position.z >  S) { b.position.z =  S; b.velocity.z = 0; }
  }
}

function applyDamping() {
  for (const c of cubes) {
    const v = c.body.velocity;
    v.x *= CONFIG.damping;
    v.z *= CONFIG.damping;
    v.y *= 0.985;
    if (Math.abs(v.x) < 0.01) v.x = 0;
    if (Math.abs(v.z) < 0.01) v.z = 0;
    if (Math.abs(v.y) < 0.01) v.y = 0;
  }
}

function resolveCollisions() {
  // 方块对碰撞：AABB 重叠检测 + 相同数字合并
  const merges = [];
  for (let i = 0; i < cubes.length; i++) {
    for (let j = i + 1; j < cubes.length; j++) {
      const a = cubes[i].body;
      const b = cubes[j].body;
      const pad = a.size + b.size;
      const dx = a.position.x - b.position.x;
      const dy = a.position.y - b.position.y;
      const dz = a.position.z - b.position.z;
      if (Math.abs(dx) < pad && Math.abs(dy) < pad && Math.abs(dz) < pad) {
        // 重叠：分离（沿最大分离轴）
        const ox = pad - Math.abs(dx);
        const oy = pad - Math.abs(dy);
        const oz = pad - Math.abs(dz);
        if (ox < oy && ox < oz) {
          const sign = dx < 0 ? -1 : 1;
          a.position.x -= sign * ox * 0.5;
          b.position.x += sign * ox * 0.5;
          a.velocity.x = 0;
          b.velocity.x = 0;
        } else if (oy < oz) {
          const sign = dy < 0 ? -1 : 1;
          a.position.y -= sign * oy * 0.5;
          b.position.y += sign * oy * 0.5;
          a.velocity.y = 0;
          b.velocity.y = 0;
        } else {
          const sign = dz < 0 ? -1 : 1;
          a.position.z -= sign * oz * 0.5;
          b.position.z += sign * oz * 0.5;
          a.velocity.z = 0;
          b.velocity.z = 0;
        }
        // 相同数字且未合并 → 合并
        if (!a.merged && !b.merged && a.number === b.number) {
          merges.push({ a: cubes[i], b: cubes[j] });
          a.merged = true; b.merged = true;
        }
      }
    }
  }

  // 执行合并
  for (const m of merges) {
    doMerge(m.a, m.b);
  }
}

function doMerge(aObj, bObj) {
  const a = aObj.body; const b = bObj.body;
  const newNumber = a.number * 2;
  const mx = (a.position.x + b.position.x) / 2;
  const my = (a.position.y + b.position.y) / 2;
  const mz = (a.position.z + b.position.z) / 2;

  // 分数：合并产生的数字
  score += newNumber;
  mergeCount++;
  if (newNumber > maxNum) maxNum = newNumber;

  // 移除两个旧方块
  removeCube(aObj);
  removeCube(bObj);

  // 生成新方块（静止，位于中点）
  spawnCube(newNumber, mx, my, mz, 0, 0, 0);

  updateHUD();

  // 达成 2048 提示
  if (newNumber === 2048) {
    // 可在此扩展弹窗，先保持游戏继续
  }
}

/* ==================== 输入：滑动冲量 ==================== */
function applySwipeImpulse(dx, dy) {
  if (gameState !== 'playing' || !settled) return;
  const adx = Math.abs(dx), ady = Math.abs(dy);
  if (adx < 12 && ady < 12) return; // 太微小，忽略

  let vx = 0, vz = 0;
  if (adx >= ady) {
    // 水平方向主导
    vx = dx > 0 ? CONFIG.impulseStrength : -CONFIG.impulseStrength;
  } else {
    // 垂直方向主导（屏幕上下映射到前后轴）
    vz = dy < 0 ? -CONFIG.impulseStrength : CONFIG.impulseStrength;
  }

  stepPhysics(new THREE.Vector3(vx, 0, vz));
  updateHUD();
}

/* ==================== 键盘输入（桌面） ==================== */
function onKeyDown(e) {
  if (gameState !== 'playing' || !settled) return;
  const map = {
    'ArrowRight': [CONFIG.impulseStrength, 0, 0],
    'ArrowLeft': [-CONFIG.impulseStrength, 0, 0],
    'ArrowUp': [0, 0, -CONFIG.impulseStrength],
    'ArrowDown': [0, 0, CONFIG.impulseStrength],
    'd': [CONFIG.impulseStrength, 0, 0], 'D': [CONFIG.impulseStrength, 0, 0],
    'a': [-CONFIG.impulseStrength, 0, 0], 'A': [-CONFIG.impulseStrength, 0, 0],
    'w': [0, 0, -CONFIG.impulseStrength], 'W': [0, 0, -CONFIG.impulseStrength],
    's': [0, 0, CONFIG.impulseStrength], 'S': [0, 0, CONFIG.impulseStrength],
  };
  if (map[e.key]) {
    e.preventDefault();
    stepPhysics(new THREE.Vector3(...map[e.key]));
    updateHUD();
  }
}

/* ==================== 游戏结束判定 ==================== */
function checkGameOver() {
  if (gameState !== 'playing') return;
  if (cubes.length >= CONFIG.maxCubes && settled) {
    // 无空位且静止 → 检查是否还有可能合并（相邻相同数字）
    let canMerge = false;
    for (let i = 0; i < cubes.length && !canMerge; i++) {
      for (let j = i + 1; j < cubes.length; j++) {
        const a = cubes[i].body, b = cubes[j].body;
        const pad = a.size + b.size;
        if (Math.abs(a.position.x - b.position.x) < pad * 1.5 &&
            Math.abs(a.position.y - b.position.y) < pad * 1.5 &&
            Math.abs(a.position.z - b.position.z) < pad * 1.5 &&
            a.number === b.number) {
          canMerge = true; break;
        }
      }
    }
    if (!canMerge) endGame();
  }
}

function endGame() {
  gameState = 'ended';
  const hud2 = document.getElementById('hud'); if (hud2) hud2.style.display = 'none';
  saveGame();
  document.getElementById('endScore').textContent = score;
  document.getElementById('endMax').textContent = maxNum;
  document.getElementById('endMerges').textContent = mergeCount;
  document.getElementById('endBest').textContent = bestScore;
  const hint = document.getElementById('endBestHint');
  if (score >= bestScore) hint.textContent = '新纪录！';
  else hint.textContent = `历史最高 ${bestScore}`;
  showScreen('screen-end');
}

/* ==================== 主循环 ==================== */
function animate(t) {
  if (lastTime === null) lastTime = t;
  const dt = Math.min((t - lastTime) / 1000, 0.1);
  lastTime = t;

  if (gameState === 'playing') {
    accTime += dt;
    while (accTime >= DT) {
      stepPhysics(null);
      accTime -= DT;
    }
    checkGameOver();
  }

  renderer.render(scene, camera);
  requestAnimationFrame(animate);
}

/* ==================== 事件绑定 ==================== */
function bindInput() {
  const wrap = document.getElementById('canvasWrap');

  // 触摸/鼠标：滑动冲量 + 拖拽旋转视角
  wrap.addEventListener('pointerdown', (e) => {
    if (gameState !== 'playing') return;
    pointer.active = true;
    pointer.startX = pointer.x = e.clientX;
    pointer.startY = pointer.y = e.clientY;
    pointer._downTime = Date.now();
  }, { passive: false });

  wrap.addEventListener('pointermove', (e) => {
    if (!pointer.active) return;
    const dx = e.clientX - pointer.x;
    const dy = e.clientY - pointer.y;
    pointer.x = e.clientX; pointer.y = e.clientY;
    // 拖拽旋转相机（缓慢）
    cameraAngle += dx * 0.003;
    cameraElev = Math.min(Math.max(cameraElev - dy * 0.003, CONFIG.cameraElevMin), CONFIG.cameraElevMax);
    updateCamera();
  }, { passive: false });

  wrap.addEventListener('pointerup', (e) => {
    if (!pointer.active) return;
    pointer.active = false;
    const dx = e.clientX - pointer.startX;
    const dy = e.clientY - pointer.startY;
    // 快速滑动产生冲量；缓慢拖拽仅视为旋转视角
    const dist = Math.sqrt(dx * dx + dy * dy);
    const dtMs = Date.now() - (pointer._downTime || Date.now());
    if (dist > 25 && dtMs < 400) {
      applySwipeImpulse(dx, dy);
    }
  });

  window.addEventListener('keydown', onKeyDown);
}

/* ==================== UI 按钮 ==================== */
function bindUI() {
  document.getElementById('btnStart').addEventListener('click', startGame);
  document.getElementById('btnAgain').addEventListener('click', startGame);
  document.getElementById('btnMenu').addEventListener('click', () => {
    const hud3 = document.getElementById('hud'); if (hud3) hud3.style.display = 'none';
    showScreen('screen-menu');
  });
  const btnPause = document.getElementById('btnPause');
  if (btnPause) btnPause.addEventListener('click', () => {
    // 暂停仅切换 settled，防止误触；实际单人游戏可忽略
    settled = !settled;
  });
}

/* ==================== 启动 ==================== */
function main() {
  loadSave();
  initThree();
  bindInput();
  const hud0 = document.getElementById('hud'); if (hud0) hud0.style.display = 'none';
  bindUI();
  showScreen('screen-menu');
}

document.addEventListener('DOMContentLoaded', main);
