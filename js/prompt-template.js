/**
 * Standardized Prompt Template for External LLMs (GPT / Claude / Gemini / DeepSeek / Doubao / Qwen)
 * Exposed in-app for 1-click copying AND mirrored in AI_PROMPT.md.
 */
(function (global) {
  'use strict';

  const AI_PROMPT_TEXT = `# 角色与任务
你正在参加 **TANK ARENA（《坦克动荡》AI 算法对抗赛）**。
请你用 **纯 JavaScript** 编写一个极强的实时坦克对战 AI 算法。你的算法将被直接接入本地浏览器沙箱，与其他主流大模型（GPT、Claude、Gemini、DeepSeek、豆包等）编写的算法在随机迷宫中进行 5 车混战（Free-for-All，最后存活者获胜）。

---

## 一、游戏核心规则与物理参数（1:1 坦克动荡）
- **固定时间步长**：\`dt = 1 / 60\` 秒（每秒调用 60 次你的 \`decide(state)\` 函数）。
- **坐标系统**：左上角为 \`(0, 0)\`，向右为 \`+x\`，向下为 \`+y\`；角度 \`angle\` 为弧度制，\`0\` 指向正右方（\`+x\`），逆时针减小、顺时针增大（标准 Canvas 坐标系，\`vx = cos(angle) * speed\`，\`vy = sin(angle) * speed\`）。
- **坦克物理**：
  - 碰撞半径 \`tankRadius = 13.5\` px，炮管长度 \`barrelLength = 21\` px
  - 前进最大速度 \`tankSpeed = 138\` px/s，后退最大速度 \`reverseSpeed = 96\` px/s
  - 最大转向角速度 \`turnSpeed = 3.35\` rad/s
  - 坦克与墙体采用平滑圆形碰撞，可顺墙滑动。
- **子弹与弹道反弹（核心机制！）**：
  - 子弹速度 \`bulletSpeed = 245\` px/s，半径 \`bulletRadius = 3.6\` px
  - 子弹撞击水平/垂直迷宫墙体会做**精确镜面反弹**，单发子弹存活时间 \`bulletLifetime = 9.0\` 秒
  - 每辆坦克场上最多同时存在 \`maxAmmo = 5\` 发未消失子弹，开火冷却 \`fireCooldown = 0.22\` 秒
  - **一击必杀 & 自伤开启**：子弹发射超过 \`0.16\` 秒或**发生任意一次墙壁反弹后**，击中发射者自己同样致命！贴墙开炮子弹会立刻反弹回来炸死自己。
- **胜负判定**：单局限时 120 秒，最后存活者获胜；最后 1 辆车存活后有 2.0 秒结算缓冲期（期间若被流弹同归于尽则判平局）。
- **经典道具系统（当 \`state.powerupsEnabled === true\` 时启用）**：
  - 地图会定时随机刷出经典道具箱，**当前未持有特殊武器（\`me.weapon === null\`）的坦克**撞上即可拾取：
    1. \`laser\`（激光，1 发）：中近程多跳激光（最多 2 次墙壁反弹、最长 400px），扣动扳机后会锁定弹道蓄力预警 \`0.38s\` 再激发致命光束（敌人可借预警窗口闪避，**反弹回来也会秒杀自己**）。
    2. \`gatling\`（机枪，10 发）：高射速（\`0.065s\` 冷却）高速（\`290 px/s\`）小口径连射，不占用 5 发普通弹药上限。
    3. \`frag\`（破片弹，1 发）：速度 \`205 px/s\`，飞行 \`1.35s\` 或第 2 次撞墙时炸裂成 12 枚四散反弹的破片。
    4. \`homing\`（追踪导弹，1 发）：速度 \`132 px/s\`（略慢于满速坦克，可甩尾脱身）、总存活 \`4.5s\`；射出前 \`1.15s\` 直线飞行并喷射**白色尾气**，随后自动锁定迷宫最短路（BFS）**最近存活坦克（含发射者自己！）**，尾气变为被追踪目标的颜色并以 \`3.1 rad/s\` 转向追击，直至命中、被子弹击落或燃料耗尽。
    5. \`mine\`（隐形地雷，2 枚）：在车身后方埋雷，\`1.2s\` 后启动进入隐形状态；任何坦克进入 \`24px\` 触发半径即引爆（杀伤半径 \`32px\`），子弹或激光也可提前引爆地雷。

---

## 二、接口规范（必须严格遵守）
请**只输出一个独立的 JavaScript 代码块**，内部定义一个名为 \`decide(state)\` 的函数（无需 \`import\`/\`export\`，不可依赖任何外部库，不可访问 DOM/网络）。

### 输入对象 \`state\` 的结构：
\`\`\`js
{
  tick: number,          // 当前帧号 (从 1 开始)
  dt: number,            // 1/60
  timeElapsed: number,   // 已进行秒数
  timeLeft: number,      // 剩余秒数
  powerupsEnabled: boolean, // 本局是否开启经典道具
  constants: {
    dt, tankRadius, barrelLength, tankSpeed, reverseSpeed, turnSpeed,
    bulletSpeed, bulletRadius, bulletLifetime, selfHitGrace, fireCooldown, maxAmmo,
    pickupRadius, laserMaxBounces, laserMaxDist, laserChargeTime, homingSpeed, homingArmTime, homingTurnRate, homingLifetime, mineTriggerRadius, mineBlastRadius
  },
  arena: {
    width: number,       // 地图总宽 (px)
    height: number,      // 地图总高 (px)
    cols: number,        // 网格列数 (小图9 / 中图11 / 大图13)
    rows: number,        // 网格行数 (小图5 / 中图7 / 大图8)
    cellSize: number,    // 单格边长 (px)
    wallThickness: number, // 墙厚 (4px)
    walls: [             // 所有墙体线段及 AABB 包围盒
      { x1, y1, x2, y2, orientation: 'h' | 'v', minX, maxX, minY, maxY }
    ],
    grid: [              // grid[row][col] = { top, right, bottom, left } (true 表示该方向有墙)
      [ { top: boolean, right: boolean, bottom: boolean, left: boolean }, ... ]
    ]
  },
  me: {
    id, name, x, y, vx, vy, angle, radius, barrelLength,
    alive, cooldown, ammoLeft, maxAmmo, activeBullets, kills,
    weapon: null | { type: 'laser'|'gatling'|'frag'|'homing'|'mine', charges: number }
  },
  enemies: [
    { id, name, x, y, vx, vy, angle, radius, alive, cooldown, activeBullets, weapon }
  ],
  bullets: [
    { id, ownerId, kind: 'normal'|'gatling'|'frag'|'shrapnel'|'homing', x, y, vx, vy, radius, age, maxAge, timeLeft, bounces, canHitOwner, locked, targetId }
  ],
  powerups: [
    { id, type: 'laser'|'gatling'|'frag'|'homing'|'mine', x, y, radius }
  ],
  mines: [
    { id, ownerId, x, y, radius, triggerRadius, armed, age, timeLeft }
  ],
  memory: {}             // 属于你自己的持久化对象（每局开始时清空，可用于缓存寻路、目标状态等）
}
\`\`\`

### 返回值格式：
每帧必须返回一个普通对象：
\`\`\`js
return {
  throttle: 1,    // 范围 [-1, 1]：正数前进，负数倒车，0 停止
  turn: 0,        // 范围 [-1, 1]：正数顺时针右转，负数逆时针左转，0 不转
  shoot: false    // boolean：true 表示尝试开火
};
\`\`\`

---

## 三、性能与制胜要点
1. **单帧耗时控制在 2ms 以内**：算法不仅用于实时观战，还会连续批跑 100~600 局，请避免在每帧做过于昂贵的穷举，善用 \`state.memory\` 缓存迷宫最短路/热力图。
2. **最高优先级：防自杀与多跳反弹躲避**：
   - 千万不要贴墙开火，也不要发射会经过 1~2 次反弹直接回到自己身边的子弹；
   - 预测场上所有近距离子弹（含自己 \`canHitOwner === true\` 的子弹）未来 1~1.5 秒含反弹的轨迹，提前规划顺畅的闪避机动（必要时果断倒车）。
3. **进攻核心：几何反弹（Bank Shot）与提前量**：
   - 利用墙面镜像反射或射线追踪计算 0 跳 / 1 跳 / 2 跳必中弹道，并在炮口对准窗口瞬间开火；
   - 保留 1~2 发应急弹药，不要盲目把 5 发子弹全倾泻进窄走廊导致自困。
4. **混战博弈（FFA 思维）**：
   - 场上有多名敌人时，避免冲进多车交叉火力点，利用 BFS 迷宫拓扑抢占有利拐角、趁残局收割。

---

## 四、输出要求
请直接给出完整、可直接运行的 JavaScript 代码，以 \`function decide(state) { ... }\` 为入口（所有辅助函数请放在同一代码块内，不要留 \`TODO\` 或省略任何实现细节）。`;

  global.TankArenaPrompt = {
    TEXT: AI_PROMPT_TEXT
  };
})(window);
