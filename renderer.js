/**
 * renderer.js — 番茄钟 Electron 渲染进程脚本
 *
 * 职责：在窗口页面里负责全部 UI 与计时逻辑（开始/暂停/重置、模式切换、
 * 进度环、统计、设置持久化、快捷键、系统通知、窗口按钮 IPC）。
 * 主进程（main.js）只处理窗口创建与最小化/隐藏，业务逻辑都在本文件。
 */

const { Notification, ipcRenderer } = require('electron');

// ── 全局状态 ────────────────────────────────────────────────────────────────
// 所有计时相关数据集中在一个对象里，便于在各函数间共享
const state = {
  mode: 'pomodoro',       // 当前模式：pomodoro | shortBreak | longBreak
  timeLeft: 25 * 60,      // 剩余秒数
  totalTime: 25 * 60,     // 本轮总秒数（用于进度环比例）
  isRunning: false,       // 是否正在倒计时
  timerId: null,          // setInterval 返回的 ID，用于暂停时 clearInterval
  completed: 0,           // 累计完成的专注（番茄）次数
  streak: 0,              // 连续完成的专注次数（每完成一个番茄 +1）
  settings: {
    pomodoro: 25,              // 专注时长（分钟）
    shortBreak: 5,             // 短休息时长（分钟）
    longBreak: 15,             // 长休息时长（分钟）
    longBreakInterval: 4,      // 每完成几个番茄后进入长休息
    autoStart: true,           // 一段结束后是否自动开始下一段
  },
};

// ── DOM 引用 ─────────────────────────────────────────────────────────────────
const $ = (id) => document.getElementById(id);
const timeDisplay = $('time-display');       // 大号时间文字 MM:SS
const phaseLabel = $('phase-label');         // 阶段提示（专注/休息/暂停等）
const progressRing = $('progress-ring');     // SVG 圆环，用 stroke-dashoffset 表示进度
const startBtn = $('start-btn');             // 开始 / 暂停 / 继续
const resetBtn = $('reset-btn');             // 重置当前模式计时
const completedCount = $('completed-count'); // 已完成番茄数
const currentStreak = $('current-streak');   // 连续专注数
const settingsPanel = $('settings-panel');   // 设置面板容器

// 圆环周长：SVG 圆半径 r=100，用于 dasharray / dashoffset 计算
const CIRCUMFERENCE = 2 * Math.PI * 100;

// ── 工具函数 ─────────────────────────────────────────────────────────────────

/** 将秒数格式化为 "MM:SS" 两位补零 */
function formatTime(sec) {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/**
 * 根据当前 mode 从 settings 里取出对应分钟数和中文标签
 * 例如 mode=pomodoro → { minutes: 25, label: '专注时间' }
 */
function getModeConfig() {
  const map = {
    pomodoro: { key: 'pomodoro', label: '专注时间' },
    shortBreak: { key: 'shortBreak', label: '短休息' },
    longBreak: { key: 'longBreak', label: '长休息' },
  };
  const cfg = map[state.mode];
  return { minutes: state.settings[cfg.key], label: cfg.label };
}

/**
 * 计算进度环应显示的 dash 长度（剩余时间占比 × 周长）
 * 时间越少，offset 越小，视觉上环越“空”
 */
function getRingProgress() {
  return state.totalTime > 0
    ? (state.timeLeft / state.totalTime) * CIRCUMFERENCE
    : 0;
}

/** 刷新时间数字与圆环进度 */
function updateDisplay() {
  timeDisplay.textContent = formatTime(state.timeLeft);
  progressRing.style.strokeDasharray = CIRCUMFERENCE;
  progressRing.style.strokeDashoffset = getRingProgress();
}

/**
 * 更新阶段文案：
 * - 运行中 → 显示当前模式对应文案
 * - 未运行且时间满 → “准备开始”
 * - 未运行且时间不满 → “已暂停”
 */
function updatePhaseLabel() {
  const labels = {
    pomodoro: '专注时段',
    shortBreak: '休息一下',
    longBreak: '长休息时间',
  };
  phaseLabel.textContent = state.isRunning
    ? labels[state.mode] || '工作中'
    : state.timeLeft === getModeConfig().minutes * 60
      ? '准备开始'
      : '已暂停';
}

/** 同步统计数字到页面 */
function updateStats() {
  completedCount.textContent = state.completed;
  currentStreak.textContent = state.streak;
}

/**
 * 开始按钮三种状态：
 * 运行中 → “暂停”；未运行且满时间 → “开始”；否则 → “继续”
 */
function updateStartBtn() {
  if (state.isRunning) {
    startBtn.textContent = '暂停';
    startBtn.classList.add('running');
  } else {
    startBtn.textContent = state.timeLeft === getModeConfig().minutes * 60 ? '开始' : '继续';
    startBtn.classList.remove('running');
  }
}

/** 高亮当前选中的模式按钮（.mode-btn.active） */
function updateModeButtons() {
  document.querySelectorAll('.mode-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.mode === state.mode);
  });
}

/** 尝试弹出 Electron 系统通知；环境不支持时静默忽略 */
function showNotification(title, body) {
  try {
    new Notification({ title, body }).show();
  } catch (_) {
    // 通知不可用时忽略
  }
}

// ── 核心计时逻辑 ─────────────────────────────────────────────────────────────

/**
 * 切换专注 / 短休 / 长休模式：
 * 若正在计时则先停止，重置 timeLeft/totalTime 为新模式时长，并刷新 UI
 */
function switchMode(mode) {
  if (state.isRunning) stopTimer();
  state.mode = mode;
  const cfg = getModeConfig();
  state.timeLeft = cfg.minutes * 60;
  state.totalTime = cfg.minutes * 60;
  updateModeButtons();
  updateDisplay();
  updatePhaseLabel();
  updateStartBtn();
  setProgressColor();
}

/** 每秒执行一次：减 1 秒，更新 UI；到 0 则结束并进入下一阶段 */
function tick() {
  state.timeLeft--;
  updateDisplay();
  // 根据剩余比例改变圆环颜色（越接近结束越红）
  setProgressColor(state.timeLeft / state.totalTime);

  if (state.timeLeft <= 0) {
    stopTimer();
    handleSessionComplete();
    return;
  }

  // 最后 1 分钟：时间文字红/白交替闪烁，提醒即将结束
  if (state.timeLeft <= 60 && state.timeLeft > 0) {
    timeDisplay.style.color = state.timeLeft % 2 === 0 ? '#ff6b6b' : '#fff';
  } else {
    timeDisplay.style.color = '#fff';
  }
}

/** 启动倒计时；若已归零则先按当前模式重置再开始 */
function startTimer() {
  if (state.isRunning) return;
  if (state.timeLeft <= 0) {
    const cfg = getModeConfig();
    state.timeLeft = cfg.minutes * 60;
    state.totalTime = cfg.minutes * 60;
    updateDisplay();
  }
  state.isRunning = true;
  state.timerId = setInterval(tick, 1000);
  updateStartBtn();
  updatePhaseLabel();
}

/** 暂停：清除 interval，恢复文字颜色，更新按钮与阶段文案 */
function stopTimer() {
  state.isRunning = false;
  clearInterval(state.timerId);
  state.timerId = null;
  timeDisplay.style.color = '#fff';
  updateStartBtn();
  updatePhaseLabel();
}

/** 重置：停止计时并把剩余时间恢复为当前模式的完整时长 */
function resetTimer() {
  stopTimer();
  const cfg = getModeConfig();
  state.timeLeft = cfg.minutes * 60;
  state.totalTime = cfg.minutes * 60;
  updateDisplay();
  setProgressColor();
  updatePhaseLabel();
}

/**
 * 一段计时结束后的流程：
 * 1. 若是专注段 → 完成数 +1、连续数 +1、发通知
 * 2. 决定下一段模式（番茄 → 短休或长休；休息 → 回到番茄）
 * 3. 若开启 autoStart 则自动 switchMode 并 startTimer
 */
function handleSessionComplete() {
  if (state.mode === 'pomodoro') {
    state.completed++;
    state.streak++;
    updateStats();
    showNotification('番茄钟', `已完成第 ${state.streak} 个专注时段！🎉`);
  } else {
    // 休息结束暂无额外逻辑（可在此扩展“跳过休息重置 streak”等）
  }

  // 决定下一阶段：每 longBreakInterval 个番茄后进入长休息，否则短休息
  let nextMode;
  if (state.mode === 'pomodoro') {
    const pomodoroCount = state.completed % state.settings.longBreakInterval;
    nextMode = pomodoroCount === 0 ? 'longBreak' : 'shortBreak';
  } else {
    nextMode = 'pomodoro';
  }

  if (state.settings.autoStart) {
    switchMode(nextMode);
    startTimer();
  } else {
    switchMode(nextMode);
  }
}

// ── 进度环颜色 ───────────────────────────────────────────────────────────────

/**
 * 按剩余时间比例变色：>30% 蓝，10%~30% 橙，≤10% 红
 * 无 ratio 参数时（如 switchMode）默认蓝色
 */
function setProgressColor(ratio) {
  const bar = progressRing;
  if (!ratio || ratio > 0.3) {
    bar.style.stroke = '#4a9eff';
  } else if (ratio > 0.1) {
    bar.style.stroke = '#ffa940';
  } else {
    bar.style.stroke = '#ff4d4f';
  }
}

// ── 设置读写（localStorage）──────────────────────────────────────────────────

/** 从 localStorage 读取设置并填回表单控件 */
function loadSettings() {
  try {
    const saved = localStorage.getItem('pomodoro-settings');
    if (saved) Object.assign(state.settings, JSON.parse(saved));
  } catch (_) {}
  $('pomodoro-time').value = state.settings.pomodoro;
  $('short-break-time').value = state.settings.shortBreak;
  $('long-break-time').value = state.settings.longBreak;
  $('long-break-interval').value = state.settings.longBreakInterval;
  $('auto-start').checked = state.settings.autoStart;
}

/**
 * 从表单写回 state.settings 并持久化；
 * 若当前未在计时，则把当前模式的剩余时间更新为新时长
 */
function saveSettings() {
  state.settings.pomodoro = parseInt($('pomodoro-time').value, 10) || 25;
  state.settings.shortBreak = parseInt($('short-break-time').value, 10) || 5;
  state.settings.longBreak = parseInt($('long-break-time').value, 10) || 15;
  state.settings.longBreakInterval = parseInt($('long-break-interval').value, 10) || 4;
  state.settings.autoStart = $('auto-start').checked;
  localStorage.setItem('pomodoro-settings', JSON.stringify(state.settings));

  const cfg = getModeConfig();
  if (!state.isRunning) {
    state.timeLeft = cfg.minutes * 60;
    state.totalTime = cfg.minutes * 60;
    updateDisplay();
    updatePhaseLabel();
  }
  settingsPanel.classList.remove('open');
}

// ── 事件绑定 ─────────────────────────────────────────────────────────────────

// 顶部三个模式按钮：点击即 switchMode
document.querySelectorAll('.mode-btn').forEach((btn) => {
  btn.addEventListener('click', () => switchMode(btn.dataset.mode));
});

// 开始按钮：运行中则暂停，否则开始
startBtn.addEventListener('click', () => {
  if (state.isRunning) stopTimer();
  else startTimer();
});

resetBtn.addEventListener('click', resetTimer);

// 设置面板：打开 / 关闭 / 保存
$('settings-toggle').addEventListener('click', () => {
  settingsPanel.classList.add('open');
});
$('settings-close').addEventListener('click', () => {
  settingsPanel.classList.remove('open');
});
$('save-settings').addEventListener('click', saveSettings);

// 自定义标题栏：通过 IPC 通知主进程最小化或隐藏窗口
$('minimize-btn').addEventListener('click', () => ipcRenderer.send('window-minimize'));
$('close-btn').addEventListener('click', () => ipcRenderer.send('window-hide'));

// 快捷键：空格 开始/暂停，R 重置，Esc 关闭设置面板
document.addEventListener('keydown', (e) => {
  if (e.key === ' ' || e.key === 'Space') {
    e.preventDefault();
    startBtn.click();
  }
  if (e.key === 'r' || e.key === 'R') resetBtn.click();
  if (e.key === 'Escape') settingsPanel.classList.remove('open');
});

// ── 初始化 ───────────────────────────────────────────────────────────────────
loadSettings();           // 恢复用户上次保存的时长等设置
switchMode('pomodoro');   // 默认进入专注模式并刷新 UI
updateStats();            // 显示 completed / streak（初始为 0）
