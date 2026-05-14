import { db } from './config.js';
import { ref, set, onValue, update } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-database.js";
import { MazeEngine } from './maze.js';

let roomId, playerRole, mazeData, engine;
let tileSize = 20;
let myPos = { x: 1, y: 1 };
let aiTimer = null;

// 動畫狀態
let visualPos = {};  // { id: {x, y} } 目前渲染位置（像素）
let anims = {};      // { id: {fromX, fromY, toX, toY, startTime} }
let latestData = null;
let animFrameId = null;
const ANIM_MS = 120; // 每格動畫時長（毫秒）

// 移動設備檢測和觸控支持
const isMobileDevice = () => /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent) || window.innerWidth <= 768;
let touchStartX = 0;
let touchStartY = 0;

const mCanvas = document.getElementById('mazeCanvas');
const fCanvas = document.getElementById('fogCanvas');
const mCtx = mCanvas.getContext('2d');
const fCtx = fCanvas.getContext('2d');

// --- 按鈕事件綁定 ---
document.getElementById('btn20').onclick = () => startGame(21);
document.getElementById('btn40').onclick = () => startGame(41);
document.getElementById('btnJoin').onclick = () => joinRoom();

// 呼叫移動邏輯的通用函數
function movePlayer(dx, dy) {
    if (!mazeData) return;
    let { x, y } = myPos;
    x += dx;
    y += dy;

    if (mazeData[y] && mazeData[y][x] === 0) {
        myPos = { x, y };
        moveTo(playerRole, x, y); // 立刻開始動畫，不等 Firebase
        revealFog(x, y);
        update(ref(db, `rooms/${roomId}/players/${playerRole}`), myPos);
    }
}

async function startGame(size) {
    roomId = Math.random().toString(36).substring(7);
    playerRole = 'player1';
    engine = new MazeEngine(size);
    mazeData = engine.generate(1, 1);

    await set(ref(db, `rooms/${roomId}`), {
        status: 'waiting',
        maze: mazeData,
        size: size,
        goal: { x: size - 2, y: size - 2 },
        players: { player1: { x: 1, y: 1 } },
        ai: { x: size - 2, y: 1 }
    });
    initGameListener();
}

function joinRoom() {
    roomId = document.getElementById('roomInput').value;
    if(!roomId) return alert("請輸入 ID");
    playerRole = 'player2';
    update(ref(db, `rooms/${roomId}`), { status: 'playing' });
    update(ref(db, `rooms/${roomId}/players/player2`), { x: 1, y: 1 });
    initGameListener();
}

// 移動某個角色到指定格子，若已有視覺位置則播放動畫
function moveTo(id, gridX, gridY) {
    const toX = gridX * tileSize;
    const toY = gridY * tileSize;
    if (!visualPos[id]) {
        // 第一次出現，直接放置不動畫
        visualPos[id] = { x: toX, y: toY };
        return;
    }
    anims[id] = {
        fromX: visualPos[id].x,
        fromY: visualPos[id].y,
        toX, toY,
        startTime: performance.now()
    };
}

function initGameListener() {
    document.getElementById('lobby').style.display = 'none';
    document.getElementById('game-container').style.display = 'block';
    document.getElementById('displayId').innerText = roomId;
    document.getElementById('displayRole').innerText = playerRole;
    
    // 移動設備上顯示虛擬控制
    if (isMobileDevice()) {
        document.getElementById('mobile-controls').classList.add('show');
        setupMobileControls();
    }

    onValue(ref(db, `rooms/${roomId}`), (snap) => {
        const data = snap.val();
        if (!data) return;
        mazeData = data.maze;
        engine = new MazeEngine(data.size);
        engine.grid = mazeData;
        tileSize = data.size === 21 ? 25 : 15;

        if (fCanvas.width === 0) initFog(data.size);

        // 遠端玩家更新動畫；本地玩家初次出現時設定初始位置
        for (const id in data.players) {
            if (id !== playerRole) {
                moveTo(id, data.players[id].x, data.players[id].y);
            } else if (!visualPos[id]) {
                visualPos[id] = { x: data.players[id].x * tileSize, y: data.players[id].y * tileSize };
            }
        }
        if (data.ai) {
            moveTo('ai', data.ai.x, data.ai.y);
        }
        latestData = data;

        if (!animFrameId) startAnimLoop();

        if (playerRole === 'player1' && data.status === 'playing' && !aiTimer) {
            startAI();
        }
    });
}

function startAI() {
    aiTimer = setInterval(() => {
        onValue(ref(db, `rooms/${roomId}`), (snap) => {
            const data = snap.val();
            if (!data || data.status !== 'playing') return;
            const p1 = data.players.player1;
            const path = engine.findPath(data.ai, p1);
            if (path.length > 0) {
                update(ref(db, `rooms/${roomId}/ai`), { x: path[0].x, y: path[0].y });
            }
        }, { onlyOnce: true });
    }, 800);
}

function startAnimLoop() {
    function loop() {
        animFrameId = requestAnimationFrame(loop);
        if (!latestData || !mazeData) return;

        // 時間驅動 tween：每個進行中的動畫依經過時間插值
        const now = performance.now();
        for (const id of Object.keys(anims)) {
            const a = anims[id];
            const t = Math.min(1, (now - a.startTime) / ANIM_MS);
            const ease = 1 - Math.pow(1 - t, 2); // ease-out quadratic
            visualPos[id] = {
                x: a.fromX + (a.toX - a.fromX) * ease,
                y: a.fromY + (a.toY - a.fromY) * ease
            };
            if (t >= 1) delete anims[id];
        }

        drawAnimated(latestData);
    }
    animFrameId = requestAnimationFrame(loop);
}

function drawAnimated(data) {
    mCtx.clearRect(0, 0, mCanvas.width, mCanvas.height);
    // 畫迷宮
    mazeData.forEach((row, y) => {
        row.forEach((cell, x) => {
            if (cell === 1) { mCtx.fillStyle = '#30363d'; mCtx.fillRect(x*tileSize, y*tileSize, tileSize, tileSize); }
        });
    });
    // 畫終點
    mCtx.fillStyle = '#f1e05a';
    mCtx.fillRect(data.goal.x*tileSize, data.goal.y*tileSize, tileSize, tileSize);
    // 畫玩家
    for (const id in data.players) {
        const vp = visualPos[id];
        if (!vp) continue;
        mCtx.fillStyle = id === 'player1' ? '#58a6ff' : '#f85149';
        mCtx.fillRect(vp.x + 2, vp.y + 2, tileSize - 4, tileSize - 4);
    }
    // 畫 AI
    if (data.ai && visualPos['ai']) {
        const vp = visualPos['ai'];
        mCtx.fillStyle = '#a371f7';
        mCtx.fillRect(vp.x + 2, vp.y + 2, tileSize - 4, tileSize - 4);
    }
}

function initFog(size) {
    fCanvas.width = mCanvas.width = size * tileSize;
    fCanvas.height = mCanvas.height = size * tileSize;
    fCtx.fillStyle = 'black';
    fCtx.fillRect(0, 0, fCanvas.width, fCanvas.height);
    revealFog(1, 1);
}

function revealFog(x, y) {
    fCtx.globalCompositeOperation = 'destination-out';
    fCtx.beginPath();
    fCtx.arc(x * tileSize + tileSize/2, y * tileSize + tileSize/2, tileSize * 2, 0, Math.PI*2);
    fCtx.fill();
}

window.onkeydown = (e) => {
    if (e.key === 'ArrowUp' || e.key === 'w') movePlayer(0, -1);
    else if (e.key === 'ArrowDown' || e.key === 's') movePlayer(0, 1);
    else if (e.key === 'ArrowLeft' || e.key === 'a') movePlayer(-1, 0);
    else if (e.key === 'ArrowRight' || e.key === 'd') movePlayer(1, 0);
};

// 虛擬方向鍵和搖杆控制
function setupMobileControls() {
    const directionMap = {
        'up': { dx: 0, dy: -1 },
        'down': { dx: 0, dy: 1 },
        'left': { dx: -1, dy: 0 },
        'right': { dx: 1, dy: 0 }
    };

    // 虛擬方向鍵按鈕
    document.querySelectorAll('.directional-pad button[data-dir]').forEach(btn => {
        btn.addEventListener('click', () => {
            const dir = btn.dataset.dir;
            const { dx, dy } = directionMap[dir];
            movePlayer(dx, dy);
        });

        btn.addEventListener('touchstart', (e) => {
            e.preventDefault();
            btn.style.opacity = '0.5';
        });

        btn.addEventListener('touchend', (e) => {
            e.preventDefault();
            btn.style.opacity = '1';
            const dir = btn.dataset.dir;
            const { dx, dy } = directionMap[dir];
            movePlayer(dx, dy);
        });
    });

    // 虛擬搖杆支持
    setupVirtualJoystick();
    
    // 滑動手勢支持
    setupSwipeGestures();
}

// 虛擬搖杆實現
function setupVirtualJoystick() {
    const joystickBase = document.getElementById('joystick-base');
    const joystickStick = document.getElementById('joystick-stick');
    
    if (!joystickBase || !joystickStick) return;
    
    let isActive = false;
    let baseRadius = 50; // 基座半徑
    let stickRadius = 20; // 搖杆半徑
    let lastDir = null;
    let lastMoveTime = 0;
    const MOVE_DELAY = 80; // 移動延遲（ms）
    
    function getJoystickCenter() {
        const rect = joystickBase.getBoundingClientRect();
        return {
            x: rect.left + rect.width / 2,
            y: rect.top + rect.height / 2
        };
    }
    
    function getDirection(x, y) {
        const center = getJoystickCenter();
        const dx = x - center.x;
        const dy = y - center.y;
        const distance = Math.sqrt(dx * dx + dy * dy);
        const angle = Math.atan2(dy, dx);
        
        // 計算距離百分比
        const percent = Math.min(1, distance / baseRadius);
        
        // 根據角度和距離判斷方向（8個方向）
        const angle8 = Math.round((angle + Math.PI) / (Math.PI / 4)) % 8;
        const directions = ['right', 'down-right', 'down', 'down-left', 'left', 'up-left', 'up', 'up-right'];
        const direction = directions[angle8];
        
        return { direction, percent };
    }
    
    function updateJoystickPosition(x, y) {
        const center = getJoystickCenter();
        let dx = x - center.x;
        let dy = y - center.y;
        const distance = Math.sqrt(dx * dx + dy * dy);
        
        // 限制搖杆在基座範圍內
        if (distance > baseRadius) {
            const scale = baseRadius / distance;
            dx *= scale;
            dy *= scale;
        }
        
        joystickStick.style.transform = `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px))`;
        
        // 判斷方向並移動
        const { direction, percent } = getDirection(x, y);
        
        if (percent > 0.4) { // 需要超過40%的偏移才觸發移動
            const now = Date.now();
            if (now - lastMoveTime > MOVE_DELAY && direction !== lastDir) {
                const directionMap = {
                    'up': { dx: 0, dy: -1 },
                    'down': { dx: 0, dy: 1 },
                    'left': { dx: -1, dy: 0 },
                    'right': { dx: 1, dy: 0 },
                    'up-left': { dx: -1, dy: -1 },
                    'up-right': { dx: 1, dy: -1 },
                    'down-left': { dx: -1, dy: 1 },
                    'down-right': { dx: 1, dy: 1 }
                };
                
                const move = directionMap[direction];
                if (move) {
                    movePlayer(move.dx, move.dy);
                    lastDir = direction;
                    lastMoveTime = now;
                }
            }
        }
    }
    
    joystickBase.addEventListener('touchstart', (e) => {
        e.preventDefault();
        isActive = true;
        lastDir = null;
        joystickStick.style.opacity = '1';
        
        const touch = e.touches[0];
        updateJoystickPosition(touch.clientX, touch.clientY);
    });
    
    document.addEventListener('touchmove', (e) => {
        if (!isActive) return;
        const touch = e.touches[0];
        updateJoystickPosition(touch.clientX, touch.clientY);
    }, { passive: true });
    
    document.addEventListener('touchend', (e) => {
        if (!isActive) return;
        isActive = false;
        lastDir = null;
        joystickStick.style.transform = 'translate(-50%, -50%)';
        joystickStick.style.opacity = '0.7';
    });
    
    // 滑鼠支持（用於測試）
    joystickBase.addEventListener('mousedown', (e) => {
        isActive = true;
        lastDir = null;
        joystickStick.style.opacity = '1';
        updateJoystickPosition(e.clientX, e.clientY);
    });
    
    document.addEventListener('mousemove', (e) => {
        if (!isActive) return;
        updateJoystickPosition(e.clientX, e.clientY);
    });
    
    document.addEventListener('mouseup', () => {
        if (!isActive) return;
        isActive = false;
        lastDir = null;
        joystickStick.style.transform = 'translate(-50%, -50%)';
        joystickStick.style.opacity = '0.7';
    });
}

// 滑動手勢支持
function setupSwipeGestures() {
    const canvas = document.getElementById('mazeCanvas');
    
    canvas.addEventListener('touchstart', (e) => {
        if (e.touches.length === 1) {
            touchStartX = e.touches[0].clientX;
            touchStartY = e.touches[0].clientY;
        }
    }, { passive: true });

    canvas.addEventListener('touchend', (e) => {
        if (e.changedTouches.length !== 1) return;
        
        const touchEndX = e.changedTouches[0].clientX;
        const touchEndY = e.changedTouches[0].clientY;
        
        const deltaX = touchEndX - touchStartX;
        const deltaY = touchEndY - touchStartY;
        const threshold = 50; // 最小滑動距離

        if (Math.abs(deltaX) > Math.abs(deltaY)) {
            // 水平滑動
            if (Math.abs(deltaX) > threshold) {
                movePlayer(deltaX > 0 ? 1 : -1, 0);
            }
        } else {
            // 垂直滑動
            if (Math.abs(deltaY) > threshold) {
                movePlayer(0, deltaY > 0 ? 1 : -1);
            }
        }
    }, { passive: true });
}
