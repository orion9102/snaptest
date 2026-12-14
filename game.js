/* 3D 合并方块 · 2408 —— 全部由 Three.js 接管（无 HTML UI） */

const CONFIG = {
  containerSize: 5.5, cubeSize: 0.45, gravity: -18.0, damping: 0.96,
  bounce: 0.0, cubeBounce: 0.0, impulseStrength: 12.0, spawnHeight: 4.2,
  spawn4Rate: 0.1, maxCubes: 32, cameraRadius: 13,
  cameraElevMin: 0.5, cameraElevMax: 1.6,
};

const NUMBER_COLORS = {
  2:{bg:'#eee4da',fg:'#776e65'},4:{bg:'#ede0c8',fg:'#776e65'},
  8:{bg:'#f2b179',fg:'#ffffff'},16:{bg:'#f59563',fg:'#ffffff'},
  32:{bg:'#f67c5f',fg:'#ffffff'},64:{bg:'#f65e3b',fg:'#ffffff'},
  128:{bg:'#edcf72',fg:'#ffffff'},256:{bg:'#edcc61',fg:'#ffffff'},
  512:{bg:'#edc850',fg:'#ffffff'},1024:{bg:'#edc53f',fg:'#ffffff'},
  2048:{bg:'#edc22e',fg:'#ffffff'},4096:{bg:'#ffcf40',fg:'#ffffff'},
  8192:{bg:'#ffcf40',fg:'#ffffff'},
};
function styleFor(n){const k=Math.min(n,8192);return NUMBER_COLORS[k]||NUMBER_COLORS[8192];}

let scene, camera, renderer, containerMesh;
let uiScene, uiCamera;
let cubes=[];
let score=0, mergeCount=0, maxNum=0, games=0;
let bestScore=0, bestNumber=0;
let gameState='menu';
let settled=true, movedThisTurn=false, accTime=0, lastTime=null;
const pointer={active:false,startX:0,startY:0,x:0,y:0,downTime:0};
let cameraAngle=-Math.PI/4, cameraElev=1.0;
let uiWidgets=[], uiNeedsRebuild=true, lastScoreForHUD=-1, hudSprite=null;

function initThree(){
  const wrap=document.getElementById('canvasWrap');
  scene=new THREE.Scene(); scene.background=new THREE.Color(0xf7f8fb);
  scene.fog=new THREE.Fog(0xf7f8fb,6,22);
  camera=new THREE.PerspectiveCamera(45,(wrap.clientWidth||window.innerWidth)/(wrap.clientHeight||window.innerHeight),0.1,100);
  renderer=new THREE.WebGLRenderer({antialias:true});
  renderer.setSize(wrap.clientWidth||window.innerWidth, wrap.clientHeight||window.innerHeight);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio||1,2));
  renderer.autoClear=false;
  wrap.appendChild(renderer.domElement);
  scene.add(new THREE.AmbientLight(0xffffff,0.7));
  const dir=new THREE.DirectionalLight(0xffffff,0.8); dir.position.set(6,10,8); scene.add(dir);
  const wallMat=new THREE.MeshStandardMaterial({color:0xffffff,transparent:true,opacity:0.06,side:THREE.BackSide});
  containerMesh=new THREE.Mesh(new THREE.BoxGeometry(CONFIG.containerSize*2,CONFIG.containerSize*2,CONFIG.containerSize*2),wallMat);
  scene.add(containerMesh);
  const floor=new THREE.Mesh(new THREE.PlaneGeometry(CONFIG.containerSize*2,CONFIG.containerSize*2),new THREE.MeshStandardMaterial({color:0xe7e9ee}));
  floor.rotation.x=-Math.PI/2; floor.position.y=-CONFIG.containerSize; scene.add(floor);
  uiScene=new THREE.Scene();
  uiCamera=new THREE.OrthographicCamera(-window.innerWidth/2,window.innerWidth/2,window.innerHeight/2,-window.innerHeight/2,0.1,10);
  uiCamera.position.z=5;
  updateCamera();
  window.addEventListener('resize',onResize);
}

function onResize(){
  const w=window.innerWidth,h=window.innerHeight;
  const wrap=document.getElementById('canvasWrap');
  if(!camera||!renderer)return;
  camera.aspect=w/h; camera.updateProjectionMatrix();
  renderer.setSize(w,h);
  uiCamera.left=-w/2;uiCamera.right=w/2;uiCamera.top=h/2;uiCamera.bottom=-h/2;
  uiCamera.updateProjectionMatrix();
  uiNeedsRebuild=true;
}

function updateCamera(){
  const x=Math.cos(cameraAngle)*Math.cos(cameraElev)*CONFIG.cameraRadius;
  const y=Math.sin(cameraElev)*CONFIG.cameraRadius;
  const z=Math.sin(cameraAngle)*Math.cos(cameraElev)*CONFIG.cameraRadius;
  camera.position.set(x,y,z); camera.lookAt(0,0,0);
}

function makeNumberTexture(number){
  const size=256;const canvas=document.createElement('canvas');
  canvas.width=size;canvas.height=size;const ctx=canvas.getContext('2d');
  const s=styleFor(number);
  ctx.fillStyle=s.bg;const r=34;ctx.beginPath();ctx.roundRect(0,0,size,size,r);ctx.fill();
  ctx.fillStyle=s.fg;ctx.textAlign='center';ctx.textBaseline='middle';
  const fs=number>=1024?96:number>=256?110:130;
  ctx.font=`bold ${fs}px -apple-system, "PingFang SC", sans-serif`;
  ctx.fillText(String(number),size/2,size/2+fs*0.08);
  const tex=new THREE.CanvasTexture(canvas);tex.needsUpdate=true;return tex;
}

function spawnCube(number,x,y,z,vx,vy,vz){
  const geo=new THREE.BoxGeometry(CONFIG.cubeSize*2,CONFIG.cubeSize*2,CONFIG.cubeSize*2);
  const tex=makeNumberTexture(number);
  const mats=Array(6).fill(0).map(()=>new THREE.MeshStandardMaterial({map:tex}));
  const mesh=new THREE.Mesh(geo,mats); mesh.castShadow=true; mesh.receiveShadow=true;
  scene.add(mesh);
  const body={position:new THREE.Vector3(x,y,z),velocity:new THREE.Vector3(vx||0,vy||0,vz||0),size:CONFIG.cubeSize,number,merged:false,id:Date.now()+Math.random()};
  const obj={mesh,body}; cubes.push(obj); updateMeshTransform(obj); return obj;
}
function updateMeshTransform(obj){
  const b=obj.body; obj.mesh.position.copy(b.position);
  obj.mesh.scale.setScalar(1+Math.min(Math.log2(Math.max(1,b.number))/60,0.15));
}
function removeCube(obj){ if(obj.mesh.parent)scene.remove(obj.mesh); const i=cubes.indexOf(obj); if(i>=0)cubes.splice(i,1); }

function loadSave(){
  try{const raw=localStorage.getItem('cube2408');if(raw){const d=JSON.parse(raw);bestScore=d.bestScore||0;bestNumber=d.bestNumber||0;games=d.games||0;}}catch(e){}
}
function saveGame(){try{localStorage.setItem('cube2408',JSON.stringify({bestScore:Math.max(bestScore,score),bestNumber:Math.max(bestNumber,maxNum),games}));}catch(e){}}

function startGame(){
  score=0;mergeCount=0;maxNum=0;games++;
  settled=true;movedThisTurn=false;cubes.forEach(c=>removeCube(c));cubes=[];
  for(let i=0;i<3;i++)spawnRandom();
  gameState='playing';uiNeedsRebuild=true;lastScoreForHUD=-1;lastTime=null;accTime=0;
  requestAnimationFrame(animate);
}

function spawnRandom(){
  if(cubes.length>=CONFIG.maxCubes)return null;
  const number=Math.random()<CONFIG.spawn4Rate?4:2;
  let placed=false,x,y,z;
  for(let t=0;t<40;t++){
    x=(Math.random()-0.5)*CONFIG.containerSize*1.4;
    y=CONFIG.spawnHeight+Math.random()*1.5;
    z=(Math.random()-0.5)*CONFIG.containerSize*1.4;
    if(!overlapsAny({position:new THREE.Vector3(x,y,z),size:CONFIG.cubeSize},null)){placed=true;break;}
  }
  if(!placed)return null;
  return spawnCube(number,x,y,z,0,0,0);
}
function overlapsAny(obj,exclude){
  const b=obj.body||obj;
  for(const c of cubes){if(c===exclude)continue;const d=c.body;
    if(Math.abs(b.position.x-d.position.x)<b.size+d.size &&
       Math.abs(b.position.y-d.position.y)<b.size+d.size &&
       Math.abs(b.position.z-d.position.z)<b.size+d.size)return true;}
  return false;
}

const DT=1/60;
function stepPhysics(inputImpulse){
  for(const c of cubes)c.body.merged=false;
  if(inputImpulse){for(const c of cubes){c.body.velocity.x+=inputImpulse.x;c.body.velocity.y+=inputImpulse.y;c.body.velocity.z+=inputImpulse.z;}
    settled=false;movedThisTurn=true;}
  const subSteps=2,subDt=DT/subSteps;
  for(let s=0;s<subSteps;s++){integrate(subDt);resolveWalls();resolveCollisions();applyDamping();}
  let moving=false;
  for(const c of cubes){const v=c.body.velocity;if(v.x*v.x+v.y*v.y+v.z*v.z>0.002)moving=true;}
  const wasSettled=settled;settled=!moving;
  if(!wasSettled&&settled&&movedThisTurn&&cubes.length<CONFIG.maxCubes){
    const spawned=spawnRandom();if(spawned)settled=false;movedThisTurn=false;
  }
}
function integrate(dt){
  for(const c of cubes){const b=c.body;
    const onFloor=b.position.y<=-CONFIG.containerSize+CONFIG.cubeSize+0.02;
    if(!onFloor)b.velocity.y+=CONFIG.gravity*dt;else b.velocity.y=0;
    b.position.x+=b.velocity.x*dt;b.position.y+=b.velocity.y*dt;b.position.z+=b.velocity.z*dt;}
}
function resolveWalls(){
  const S=CONFIG.containerSize-CONFIG.cubeSize;
  for(const c of cubes){const b=c.body;
    if(b.position.x<-S){b.position.x=-S;b.velocity.x=0;}
    if(b.position.x>S){b.position.x=S;b.velocity.x=0;}
    if(b.position.y<-S){b.position.y=-S;b.velocity.y=0;}
    if(b.position.y>S){b.position.y=S;b.velocity.y=0;}
    if(b.position.z<-S){b.position.z=-S;b.velocity.z=0;}
    if(b.position.z>S){b.position.z=S;b.velocity.z=0;}
  }
}
function applyDamping(){
  for(const c of cubes){const v=c.body.velocity;
    v.x*=CONFIG.damping;v.z*=CONFIG.damping;v.y*=0.985;
    if(Math.abs(v.x)<0.01)v.x=0;if(Math.abs(v.z)<0.01)v.z=0;if(Math.abs(v.y)<0.01)v.y=0;}
}
function resolveCollisions(){
  const merges=[];
  for(let i=0;i<cubes.length;i++){
    for(let j=i+1;j<cubes.length;j++){
      const a=cubes[i].body,b=cubes[j].body;
      const pad=a.size+b.size;
      const dx=a.position.x-b.position.x,dy=a.position.y-b.position.y,dz=a.position.z-b.position.z;
      if(Math.abs(dx)<pad&&Math.abs(dy)<pad&&Math.abs(dz)<pad){
        const ox=pad-Math.abs(dx),oy=pad-Math.abs(dy),oz=pad-Math.abs(dz);
        if(ox<oy&&ox<oz){const sign=dx<0?-1:1;a.position.x-=sign*ox*0.5;b.position.x+=sign*ox*0.5;a.velocity.x=0;b.velocity.x=0;}
        else if(oy<oz){const sign=dy<0?-1:1;a.position.y-=sign*oy*0.5;b.position.y+=sign*oy*0.5;a.velocity.y=0;b.velocity.y=0;}
        else{const sign=dz<0?-1:1;a.position.z-=sign*oz*0.5;b.position.z+=sign*oz*0.5;a.velocity.z=0;b.velocity.z=0;}
        if(!a.merged&&!b.merged&&a.number===b.number){merges.push({a:cubes[i],b:cubes[j]});a.merged=true;b.merged=true;}
      }
    }
  }
  for(const m of merges){
    const a=m.a.body,b=m.b.body;const newNumber=a.number*2;
    const mx=(a.position.x+b.position.x)/2,my=(a.position.y+b.position.y)/2,mz=(a.position.z+b.position.z)/2;
    score+=newNumber;mergeCount++;if(newNumber>maxNum)maxNum=newNumber;
    removeCube(m.a);removeCube(m.b);spawnCube(newNumber,mx,my,mz,0,0,0);
  }
}

function checkGameOver(){
  if(gameState!=='playing')return;
  if(cubes.length>=CONFIG.maxCubes&&settled){
    let canMerge=false;
    for(let i=0;i<cubes.length&&!canMerge;i++){
      for(let j=i+1;j<cubes.length;j++){
        const a=cubes[i].body,b=cubes[j].body;const pad=a.size+b.size;
        if(Math.abs(a.position.x-b.position.x)<pad*1.5&&Math.abs(a.position.y-b.position.y)<pad*1.5&&Math.abs(a.position.z-b.position.z)<pad*1.5&&a.number===b.number){canMerge=true;break;}
      }
    }
    if(!canMerge)endGame();
  }
}
function endGame(){gameState='ended';saveGame();uiNeedsRebuild=true;}

function applySwipeImpulse(dx,dy){
  if(gameState!=='playing'||!settled)return;
  const adx=Math.abs(dx),ady=Math.abs(dy);
  if(adx<12&&ady<12)return;
  let vx=0,vz=0;
  if(adx>=ady)vx=dx>0?CONFIG.impulseStrength:-CONFIG.impulseStrength;
  else vz=dy<0?-CONFIG.impulseStrength:CONFIG.impulseStrength;
  stepPhysics(new THREE.Vector3(vx,0,vz));
}
function onKeyDown(e){
  if(gameState!=='playing'||!settled)return;
  const map={'ArrowRight':[CONFIG.impulseStrength,0,0],'ArrowLeft':[-CONFIG.impulseStrength,0,0],'ArrowUp':[0,0,-CONFIG.impulseStrength],'ArrowDown':[0,0,CONFIG.impulseStrength],'d':[CONFIG.impulseStrength,0,0],'D':[CONFIG.impulseStrength,0,0],'a':[-CONFIG.impulseStrength,0,0],'A':[-CONFIG.impulseStrength,0,0],'w':[0,0,-CONFIG.impulseStrength],'W':[0,0,-CONFIG.impulseStrength],'s':[0,0,CONFIG.impulseStrength],'S':[0,0,CONFIG.impulseStrength]};
  if(map[e.key]){e.preventDefault();stepPhysics(new THREE.Vector3(...map[e.key]));}
}

/* ==================== UI（Three.js 正交） ==================== */
function clearUI(){
  for(const w of uiWidgets){if(w.sprite.parent)uiScene.remove(w.sprite);
    if(w.sprite.material&&w.sprite.material.map)w.sprite.material.map.dispose();
    if(w.sprite.material)w.sprite.material.dispose();}
  uiWidgets=[];
}
function addWidget(sprite,x,y,w,h,onClick){sprite.position.set(x,y,0);uiScene.add(sprite);uiWidgets.push({sprite,x,y,w,h,onClick});}
function makeCanvasSprite(drawFn,w,h){
  const canvas=document.createElement('canvas');canvas.width=w;canvas.height=h;
  const ctx=canvas.getContext('2d');drawFn(ctx,w,h);
  const tex=new THREE.CanvasTexture(canvas);tex.needsUpdate=true;
  const mat=new THREE.SpriteMaterial({map:tex,transparent:true});
  const sprite=new THREE.Sprite(mat);sprite.scale.set(w,h,1);return sprite;
}
function roundRect(ctx,x,y,w,h,r){ctx.beginPath();ctx.moveTo(x+r,y);ctx.lineTo(x+w-r,y);ctx.quadraticCurveTo(x+w,y,x+w,y+r);ctx.lineTo(x+w,y+h-r);ctx.quadraticCurveTo(x+w,y+h,x+w-r,y+h);ctx.lineTo(x+r,y+h);ctx.quadraticCurveTo(x,y+h,x,y+h-r);ctx.lineTo(x,y+r);ctx.quadraticCurveTo(x,y,x+r,y);ctx.closePath();}

function buildMenuUI(){
  clearUI();
  const w=window.innerWidth,h=window.innerHeight;
  const cardW=Math.min(420,w*0.88),cardH=360;
  const card=makeCanvasSprite((ctx,W,H)=>{
    ctx.fillStyle='rgba(255,255,255,0.92)';roundRect(ctx,0,0,W,H,20);ctx.fill();
    ctx.strokeStyle='rgba(0,0,0,0.06)';ctx.lineWidth=1;ctx.stroke();
    ctx.fillStyle='#1c1c1e';ctx.font='bold 30px -apple-system, "PingFang SC", sans-serif';ctx.textAlign='center';
    ctx.fillText('3D 合并方块',W/2,52);
    ctx.fillStyle='#6b6b70';ctx.font='14px -apple-system, "PingFang SC", sans-serif';
    ctx.fillText('2408 · 三维空间里的数字合并',W/2,82);
    const stats=[{label:'历史最高分',value:bestScore},{label:'历史最大数字',value:bestNumber},{label:'已玩局数',value:games}];
    const sw=(W-40)/3;
    stats.forEach((st,i)=>{const x=20+i*sw;ctx.fillStyle='rgba(0,0,0,0.05)';roundRect(ctx,x,110,sw-8,60,12);ctx.fill();
      ctx.fillStyle='#6b6b70';ctx.font='11px -apple-system, "PingFang SC", sans-serif';ctx.fillText(st.label,x+(sw-8)/2,132);
      ctx.fillStyle='#1c1c1e';ctx.font='bold 18px -apple-system, "PingFang SC", sans-serif';ctx.fillText(String(st.value),x+(sw-8)/2,158);});
    ctx.fillStyle='#0a62d0';roundRect(ctx,(W-200)/2,200,200,46,12);ctx.fill();
    ctx.fillStyle='#ffffff';ctx.font='bold 15px -apple-system, "PingFang SC", sans-serif';ctx.fillText('开始游戏',W/2,229);
    ctx.fillStyle='#6b6b70';ctx.font='12px -apple-system, "PingFang SC", sans-serif';
    ctx.fillText('手机：滑动屏幕推动方块；双指旋转视角。',W/2,280);
    ctx.fillText('桌面：WASD/方向键倾斜容器；鼠标拖拽旋转视角。',W/2,300);
  },cardW,cardH);
  addWidget(card,0,0,cardW,cardH,null);
  const btn=makeCanvasSprite(()=>{},200,46);btn.material.opacity=0;
  addWidget(btn,0,-cardH/2+200+23,200,46,()=>startGame());
}

function buildEndUI(){
  clearUI();
  const w=window.innerWidth,h=window.innerHeight;
  const cardW=Math.min(420,w*0.88),cardH=380;
  const bestHint=score>=bestScore?'新纪录！':`历史最高 ${bestScore}`;
  const card=makeCanvasSprite((ctx,W,H)=>{
    ctx.fillStyle='rgba(255,255,255,0.92)';roundRect(ctx,0,0,W,H,20);ctx.fill();
    ctx.fillStyle='#1c1c1e';ctx.font='bold 24px -apple-system, "PingFang SC", sans-serif';ctx.textAlign='center';
    ctx.fillText('本局结束',W/2,46);
    ctx.fillStyle='#0a62d0';ctx.font='bold 60px -apple-system, "PingFang SC", sans-serif';ctx.fillText(String(score),W/2,120);
    ctx.fillStyle='#6b6b70';ctx.font='13px -apple-system, "PingFang SC", sans-serif';ctx.fillText(bestHint,W/2,145);
    const stats=[{label:'最大数字',value:maxNum},{label:'合并次数',value:mergeCount},{label:'历史最高',value:bestScore}];
    const sw=(W-40)/3;
    stats.forEach((st,i)=>{const x=20+i*sw;ctx.fillStyle='rgba(0,0,0,0.05)';roundRect(ctx,x,170,sw-8,60,12);ctx.fill();
      ctx.fillStyle='#6b6b70';ctx.font='11px -apple-system, "PingFang SC", sans-serif';ctx.fillText(st.label,x+(sw-8)/2,192);
      ctx.fillStyle='#1c1c1e';ctx.font='bold 18px -apple-system, "PingFang SC", sans-serif';ctx.fillText(String(st.value),x+(sw-8)/2,218);});
    ctx.fillStyle='#0a62d0';roundRect(ctx,(W-200)/2-110,260,200,46,12);ctx.fill();
    ctx.fillStyle='#ffffff';ctx.font='bold 15px -apple-system, "PingFang SC", sans-serif';ctx.fillText('再来一局',(W-200)/2-110+100,289);
    ctx.fillStyle='rgba(0,0,0,0.06)';roundRect(ctx,(W-200)/2+110,260,200,46,12);ctx.fill();
    ctx.fillStyle='#1c1c1e';ctx.fillText('返回主菜单',(W-200)/2+110+100,289);
  },cardW,cardH);
  addWidget(card,0,0,cardW,cardH,null);
  const again=makeCanvasSprite(()=>{},200,46);again.material.opacity=0;
  addWidget(again,-110,-cardH/2+260+23,200,46,()=>startGame());
  const menu=makeCanvasSprite(()=>{},200,46);menu.material.opacity=0;
  addWidget(menu,110,-cardH/2+260+23,200,46,()=>{gameState='menu';uiNeedsRebuild=true;});
}

function updateHUDSprite(){
  if(gameState!=='playing'){if(hudSprite){uiScene.remove(hudSprite);hudSprite=null;}return;}
  if(score===lastScoreForHUD&&hudSprite)return;
  lastScoreForHUD=score;
  if(hudSprite)uiScene.remove(hudSprite);
  const w=260,h=52;
  const canvas=document.createElement('canvas');canvas.width=w;canvas.height=h;
  const ctx=canvas.getContext('2d');
  ctx.fillStyle='rgba(255,255,255,0.85)';roundRect(ctx,0,0,w,h,12);ctx.fill();
  ctx.fillStyle='#6b6b70';ctx.font='11px -apple-system, "PingFang SC", sans-serif';ctx.textAlign='left';
  ctx.fillText('分数',14,20);ctx.fillStyle='#1c1c1e';ctx.font='bold 18px -apple-system, "PingFang SC", sans-serif';ctx.fillText(String(score),14,42);
  ctx.fillStyle='#6b6b70';ctx.font='11px -apple-system, "PingFang SC", sans-serif';ctx.fillText('最大',130,20);
  ctx.fillStyle='#1c1c1e';ctx.font='bold 18px -apple-system, "PingFang SC", sans-serif';ctx.fillText(String(maxNum),130,42);
  const tex=new THREE.CanvasTexture(canvas);tex.needsUpdate=true;
  const mat=new THREE.SpriteMaterial({map:tex,transparent:true});
  hudSprite=new THREE.Sprite(mat);hudSprite.scale.set(w,h,1);
  const ww=window.innerWidth,hh=window.innerHeight;
  hudSprite.position.set(-ww/2+w/2+20,hh/2-h/2-20,0);
  uiScene.add(hudSprite);
}

function animate(t){
  if(lastTime===null)lastTime=t;
  const dt=Math.min((t-lastTime)/1000,0.1);lastTime=t;
  if(gameState==='playing'){accTime+=dt;while(accTime>=DT){stepPhysics(null);accTime-=DT;}checkGameOver();}
  if(uiNeedsRebuild){clearUI();if(gameState==='menu')buildMenuUI();else if(gameState==='ended')buildEndUI();uiNeedsRebuild=false;}
  updateHUDSprite();
  renderer.clear();renderer.render(scene,camera);renderer.render(uiScene,uiCamera);
  requestAnimationFrame(animate);
}

function bindInput(){
  const wrap=document.getElementById('canvasWrap');
  wrap.addEventListener('pointerdown',(e)=>{
    if(gameState==='playing'){pointer.active=true;pointer.startX=pointer.x=e.clientX;pointer.startY=pointer.y=e.clientY;pointer.downTime=Date.now();}
    else handleUIClick(e);
  },{passive:false});
  wrap.addEventListener('pointermove',(e)=>{
    if(!pointer.active)return;
    const dx=e.clientX-pointer.x,dy=e.clientY-pointer.y;
    pointer.x=e.clientX;pointer.y=e.clientY;
    cameraAngle+=dx*0.003;cameraElev=Math.min(Math.max(cameraElev-dy*0.003,CONFIG.cameraElevMin),CONFIG.cameraElevMax);
    updateCamera();
  },{passive:false});
  wrap.addEventListener('pointerup',(e)=>{
    if(!pointer.active)return;pointer.active=false;
    const dx=e.clientX-pointer.startX,dy=e.clientY-pointer.startY;
    const dist=Math.sqrt(dx*dx+dy*dy);const dtMs=Date.now()-(pointer.downTime||Date.now());
    if(dist>25&&dtMs<400)applySwipeImpulse(dx,dy);
  });
  window.addEventListener('keydown',onKeyDown);
}
function handleUIClick(e){
  const rect=renderer.domElement.getBoundingClientRect();
  const ndcX=(e.clientX-rect.left)/rect.width*2-1;
  const ndcY=-(e.clientY-rect.top)/rect.height*2+1;
  const worldX=ndcX*(uiCamera.right-uiCamera.left)/2+(uiCamera.left+uiCamera.right)/2;
  const worldY=ndcY*(uiCamera.top-uiCamera.bottom)/2+(uiCamera.bottom+uiCamera.top)/2;
  for(const w of uiWidgets){if(!w.onClick)continue;
    const hw=w.w/2,hh=w.h/2;
    if(worldX>=w.x-hw&&worldX<=w.x+hw&&worldY>=w.y-hh&&worldY<=w.y+hh){w.onClick();uiNeedsRebuild=true;break;}}
}

function main(){loadSave();initThree();bindInput();uiNeedsRebuild=true;requestAnimationFrame(animate);}
window.addEventListener('DOMContentLoaded',main);
