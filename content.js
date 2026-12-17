// Block The Pig Tracker
//
// Timing rule: the clock starts when round 1 begins and stops when the
// achievement menu is opened with all eight achievements collected.
//
// Training mode draws the pig's planned escape on the board. A run is never
// timed while it is on, and turning it on ends any run in progress.
//
// This runs in the page's own world ("world": "MAIN" in manifest.json) because
// the menu being open is only visible in the game's memory, never in
// localStorage. It only ever reads the game. The single thing it changes is the
// game's save, and only when Reset is pressed.

(() => {
    'use strict';

    const SAVE_PREFIX = 'btp_';              // every key the game writes starts with this
    const RUN_KEY = 'btptracker_run';        // the current run, so a refresh does not lose it
    const RESET_KEY = 'btptracker_reset';    // set by Reset, acted on at the next page load
    const TRAINING_KEY = 'btptracker_training';    // per tab, so a new tab starts with it off
    const GAME_URL = 'https://www.mathplayground.com/mobile_block_the_pig/';

    // Same order as the in-game menu. `progress` returns [current, target].
    // Chase and Build both count pig moves in the current round. The menu says
    // Build needs 15 blocks, but the game awards it on the pig's 12th move,
    // which is the 14th block.
    const ACHIEVEMENTS = [
        { id: '5rounds',    name: 'Rounds', progress: s => [s.roundsCleared, 5] },
        { id: '10rounds',   name: 'Rounds', progress: s => [s.roundsCleared, 10] },
        { id: '20rounds',   name: 'Rounds', progress: s => [s.roundsCleared, 20] },
        { id: '25pigs',     name: 'Pigs',   progress: s => [s.pigs, 25] },
        { id: '100pigs',    name: 'Pigs',   progress: s => [s.pigs, 100] },
        { id: 'imprisoner', name: 'Jail',   progress: null },
        { id: 'pursuer',    name: 'Chase',  progress: s => [s.pigMoves, 20] },
        { id: 'builder',    name: 'Build',  progress: s => [s.pigMoves, 12] },
    ];

    // ---------------------------------------------------------------- reset

    function requestReset() {
        // The save is wiped on the next load, before the game's scripts run, so
        // the game cannot write anything back in between.
        sessionStorage.setItem(RESET_KEY, '1');
        location.reload();
    }

    function finishReset() {
        if (sessionStorage.getItem(RESET_KEY) === null) return;
        sessionStorage.removeItem(RESET_KEY);
        sessionStorage.removeItem(RUN_KEY);
        // Other Math Playground games share this storage, so only touch ours.
        for (const key of Object.keys(localStorage)) {
            if (key.startsWith(SAVE_PREFIX)) localStorage.removeItem(key);
        }
    }

    // ---------------------------------------------------- reading the game

    function readSave() {
        const read = name => localStorage.getItem(SAVE_PREFIX + name);
        return {
            earned: ACHIEVEMENTS.map(a => read('ach_' + a.id) === '1'),
            pigs: Number(read('pig_count')) || 0,
            topRound: Number(read('maxround')) || 0,
        };
    }

    function isFresh(save) {
        return !save.earned.includes(true) && save.pigs === 0 && save.topRound === 0;
    }

    // The game is a Construct 2 export. Its property names are minified, but
    // layout, event sheet and variable names are not, so look things up by those.
    const LAYOUTS = ['LoaderLayout', 'MenuLayout', 'TutorialLayout', 'FieldLayout', 'OrientLayout'];
    const POPUPS = ['WinLayer', 'LoseLayer', 'QuitLayer', 'TutorialQuestion'];
    let game = null;

    const isObject = v => v !== null && typeof v === 'object';

    // Finds where the runtime keeps the current screen. While the game switches
    // screens, a second slot briefly holds the upcoming one and is empty the rest
    // of the time. Picking that one by mistake would leave us blind, so only
    // accept a slot when it is the only one filled.
    function findLayoutKey(runtime) {
        const keys = Object.keys(runtime).filter(k => isObject(runtime[k]) && LAYOUTS.includes(runtime[k].name));
        return keys.length === 1 ? keys[0] : null;
    }

    function connectToGame() {
        const runtime = window.cr_getC2Runtime?.();
        if (!runtime) return null;

        const sheets = Object.values(runtime).find(v => isObject(v) && v.FieldEvents && v.MenuEvents);
        if (!sheets || !findLayoutKey(runtime)) return null;

        const findVariable = (sheet, name) => Object.values(sheet)
            .filter(Array.isArray).flat()
            .find(v => isObject(v) && v.name === name && typeof v.data === 'number');
        const level = findVariable(sheets.FieldEvents, 'LevelId');
        const moves = findVariable(sheets.FieldEvents, 'StepCount');
        const menuOpen = findVariable(sheets.MenuEvents, 'ShowAchievements');
        if (!level || !moves || !menuOpen) return null;

        // Only training mode uses this one, so the timer works without it.
        const blocksLeft = findVariable(sheets.FieldEvents, 'UserStoneCount');

        let layoutKey = findLayoutKey(runtime);
        const currentLayout = () => {
            if (!isObject(runtime[layoutKey])) layoutKey = findLayoutKey(runtime) ?? layoutKey;
            return runtime[layoutKey];
        };

        return {
            layout: () => currentLayout()?.name,
            roundsCleared: () => level.data,        // resets to 0 when the pig escapes
            pigMoves: () => moves.data,             // resets to 0 each round
            achievementMenuOpen: () => menuOpen.data === 1,

            blocksUntilPigMoves: () => Math.max(blocksLeft?.data ?? 1, 1),
            popupOpen: () => Object.values(currentLayout() ?? {}).filter(Array.isArray).flat()
                .some(v => isObject(v) && POPUPS.includes(v.name) && v.visible),
            board: () => readBoard(runtime),
        };
    }

    // Cells are numbered left to right, top to bottom: cell = y * COLS + x.
    const COLS = 5;
    const ROWS = 11;

    // The game's board object labels itself 'BOARD' and holds a 5 x 11 array.
    // Each cell has its tile at level 0, and the pig or a block at level 1.
    let boardPath = null;
    let pigType = null;

    function findBoard(runtime) {
        const isCells = v => Array.isArray(v) && v.length === COLS
            && v.every(column => Array.isArray(column) && column.length === ROWS);
        for (const type of Object.values(runtime.types ?? {})) {
            for (const [listKey, list] of Object.entries(type)) {
                if (!Array.isArray(list) || !isObject(list[0])) continue;
                if (!Object.values(list[0]).includes('BOARD')) continue;
                const cellsKey = Object.keys(list[0]).find(k => isCells(list[0][k]));
                if (cellsKey) return { type, listKey, cellsKey };
            }
        }
        return null;
    }

    function readBoard(runtime) {
        boardPath ??= findBoard(runtime);
        const cells = boardPath?.type[boardPath.listKey][0]?.[boardPath.cellsKey];
        if (!cells) return null;

        const pieces = new Map();                // id -> cell
        for (let y = 0; y < ROWS; y++) {
            for (let x = 0; x < COLS; x++) {
                const id = cells[x]?.[y]?.[1];
                if (id !== undefined && id !== null) pieces.set(id, y * COLS + x);
            }
        }

        // Blocks all share a type. The pig is the only piece of its own.
        const { listKey } = boardPath;
        pigType ??= Object.values(runtime.types)
            .find(t => Array.isArray(t[listKey]) && t[listKey].length === 1 && pieces.has(t[listKey][0].uid));
        if (!pigType) return null;

        const pig = pieces.get(pigType[listKey][0]?.uid) ?? null;      // null once it has run off
        return { pig, blocks: new Set([...pieces.values()].filter(cell => cell !== pig)) };
    }

    // ------------------------------------------------- how the pig chooses

    // This repeats the game's own logic, which has no randomness in it:
    //   1. Measure the shortest route to every edge cell, in the order of EXITS.
    //   2. Aim for the closest one. If several tie, the first one checked wins.
    //   3. Take one step along that route, then start over after your next block.
    // Every order below decides ties, so do not rearrange them.

    const EXITS = [
        ...Array.from({ length: COLS }, (_, x) => x),                               // top row
        ...Array.from({ length: COLS }, (_, x) => (ROWS - 1) * COLS + x),           // bottom row
        ...Array.from({ length: ROWS }, (_, y) => y * COLS),                        // left side
        ...Array.from({ length: ROWS }, (_, y) => y * COLS + COLS - 1),             // right side
    ];

    // Right, down-right, down-left, left, up-left, up-right.
    // Odd rows sit half a cell further right than even rows.
    const EVEN_ROW = [[1, 0], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1]];
    const ODD_ROW = [[1, 0], [1, 1], [0, 1], [-1, 0], [0, -1], [1, -1]];

    // Returns the cells the pig plans to walk through, or null if it is trapped.
    function planEscape(pig, blocks) {
        const distance = new Map([[pig, 0]]);
        const cameFrom = new Map();              // cell -> every equally short way in
        const queue = [pig];
        for (const cell of queue) {              // grows as cells are reached
            const x = cell % COLS;
            const y = Math.floor(cell / COLS);
            (y % 2 ? ODD_ROW : EVEN_ROW).forEach(([dx, dy], direction) => {
                if (x + dx < 0 || x + dx >= COLS || y + dy < 0 || y + dy >= ROWS) return;
                const next = (y + dy) * COLS + x + dx;
                if (blocks.has(next)) return;
                if (!distance.has(next)) {
                    distance.set(next, distance.get(cell) + 1);
                    cameFrom.set(next, [{ cell, direction }]);
                    queue.push(next);
                } else if (distance.get(next) === distance.get(cell) + 1) {
                    cameFrom.get(next).push({ cell, direction });
                }
            });
        }

        let exit = null;
        for (const cell of EXITS) {
            if (cell === pig || !distance.has(cell)) continue;
            if (exit === null || distance.get(cell) < distance.get(exit)) exit = cell;
        }
        if (exit === null) return null;

        // Walk back from the exit. Where routes tie, the game takes the first
        // way in that changes direction.
        const path = [];
        let cell = exit;
        let lastDirection = null;
        while (cell !== pig) {
            path.unshift(cell);
            const ways = cameFrom.get(cell);
            const way = ways.find(w => w.direction !== lastDirection) ?? ways.at(-1);
            cell = way.cell;
            lastDirection = way.direction;
        }
        return path;
    }

    // ------------------------------------------------------------- the run

    // Times are epoch milliseconds, so they still make sense after a refresh.
    const now = () => performance.timeOrigin + performance.now();

    // phase: 'stale'    save has progress from before, and no run is being timed
    //        'ready'    save is empty, waiting for round 1
    //        'running'
    //        'finished'
    let run;

    function loadRun() {
        if (isFresh(readSave())) return { phase: 'ready' };
        const saved = sessionStorage.getItem(RUN_KEY);
        return saved ? JSON.parse(saved) : { phase: 'stale' };
    }

    function storeRun() {
        sessionStorage.setItem(RUN_KEY, JSON.stringify(run));
    }

    // ------------------------------------------------------------ training

    let training = sessionStorage.getItem(TRAINING_KEY) === '1';
    let confirmEndRun = 0;      // time until which a second click ends the run
    let pointer = null;         // last mouse position, for trying out a block
    let plan = null;            // the pig's plan for this frame
    let drawn = 'null';         // the plan on screen, to skip needless redraws

    function toggleTraining() {
        if (!training && run.phase === 'running' && performance.now() > confirmEndRun) {
            confirmEndRun = performance.now() + 3000;
            return;
        }
        confirmEndRun = 0;
        training = !training;
        if (training) {
            sessionStorage.setItem(TRAINING_KEY, '1');
            if (run.phase === 'running') {
                sessionStorage.removeItem(RUN_KEY);
                run = { phase: 'stale' };
            }
        } else {
            sessionStorage.removeItem(TRAINING_KEY);
            run = loadRun();
        }
        ui.train.setAttribute('aria-pressed', training);
    }

    // The tutorial uses the same board and the same pig.
    const onBoard = () => ['FieldLayout', 'TutorialLayout'].includes(game.layout());

    // Centre of a cell in the game's own 320 x 480 coordinates.
    function cellCentre(cell) {
        const y = Math.floor(cell / COLS);
        return [50 + 50 * (cell % COLS) + 25 * (y % 2), 50 + 38 * y];
    }

    function cellUnderPointer() {
        if (!pointer) return null;
        const board = ui.training.getBoundingClientRect();
        const scale = board.width / 320;
        const y = Math.round(((pointer.y - board.top) / scale - 50) / 38);
        const x = Math.round(((pointer.x - board.left) / scale - 50 - 25 * Math.abs(y % 2)) / 50);
        return x >= 0 && x < COLS && y >= 0 && y < ROWS ? y * COLS + x : null;
    }

    // The pig moves after your block lands, so its next move depends on that
    // block. Over a free cell this answers "what if I block here?".
    function makePlan() {
        if (!training || !game || !onBoard() || game.popupOpen()) return null;
        const board = game.board();
        if (!board) return null;
        const { pig, blocks } = board;
        if (pig === null || EXITS.includes(pig)) return { escaped: true, tryBlock: null, path: null };
        let tryBlock = cellUnderPointer();
        if (tryBlock === pig || blocks.has(tryBlock)) tryBlock = null;
        const path = planEscape(pig, tryBlock === null ? blocks : new Set(blocks).add(tryBlock));
        return { pig, tryBlock, path };
    }

    function hexagon(cell, className) {
        const [x, y] = cellCentre(cell);
        const corners = [[0, -25], [25, -12.5], [25, 12.5], [0, 25], [-25, 12.5], [-25, -12.5]];
        return `<polygon class="${className}" points="${corners.map(([dx, dy]) => `${x + dx},${y + dy}`).join(' ')}"/>`;
    }

    function drawPlan() {
        plan = makePlan();
        if (JSON.stringify(plan) === drawn) return;
        drawn = JSON.stringify(plan);

        let drawing = '';
        if (plan && plan.tryBlock !== null) {
            drawing += hexagon(plan.tryBlock, plan.path ? 'btp-try' : 'btp-try btp-traps');
        }
        if (plan?.path) {
            const points = [plan.pig, ...plan.path].map(cellCentre);
            const line = points.map(p => p.join(',')).join(' ');
            const [nextX, nextY] = points[1];
            drawing += `<polyline class="btp-path-edge" points="${line}"/><polyline class="btp-path" points="${line}"/>`
                + points.slice(2).map(([x, y]) => `<circle class="btp-step" cx="${x}" cy="${y}" r="5"/>`).join('')
                + hexagon(plan.path[0], 'btp-next')
                + `<text class="btp-next-label" x="${nextX}" y="${nextY}">NEXT</text>`;
        }
        ui.training.innerHTML = drawing;
    }

    function trainingStatus() {
        if (!onBoard() || game.popupOpen()) return 'Runs are not timed';
        if (!plan) return "Can't read the board";
        if (plan.escaped) return 'The pig got out';
        if (!plan.path) return plan.tryBlock === null ? 'The pig is trapped' : 'This block traps the pig';
        const wait = game.blocksUntilPigMoves();
        if (wait > 1) return `Pig moves after ${wait} more blocks`;
        const steps = plan.path.length;
        return `${steps} ${steps === 1 ? 'move' : 'moves'} from the edge`;
    }

    // ------------------------------------------------------- run, continued

    function updateRun(save) {
        if (run.phase === 'ready' && game.layout() === 'FieldLayout') {
            run = { phase: 'running', start: now(), end: null, splits: {} };
            storeRun();
        }
        if (run.phase !== 'running') return;

        ACHIEVEMENTS.forEach((a, i) => {
            if (save.earned[i] && !(a.id in run.splits)) {
                run.splits[a.id] = now() - run.start;
                storeRun();
            }
        });
        if (!save.earned.includes(false) && game.layout() === 'MenuLayout' && game.achievementMenuOpen()) {
            run.phase = 'finished';
            run.end = now();
            storeRun();
        }
    }

    // ------------------------------------------------------------- overlay

    const ui = {};

    function buildOverlay() {
        const root = document.createElement('div');
        root.id = 'btp-tracker';
        // Math Playground also shows the game inside other pages. One of them has
        // no space beside the board, so styles.css shows only the link there.
        root.classList.toggle('btp-framed', window !== window.top);
        root.innerHTML = `
            <div class="btp-time"></div>
            <div class="btp-status"></div>
            <div class="btp-grid">
                ${ACHIEVEMENTS.map(a => `
                    <div class="btp-tile">
                        <img src="images/ach_${a.id}-sheet0.png" alt="">
                        <span class="btp-name">${a.name}</span>
                        <span class="btp-value"></span>
                    </div>`).join('')}
            </div>
            <button type="button" class="btp-train" aria-pressed="${training}"></button>
            <button type="button" class="btp-reset">Reset run</button>
            <a class="btp-open" href="${GAME_URL}" target="_top">Open with tracker</a>`;

        const board = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        board.id = 'btp-training';
        board.setAttribute('viewBox', '0 0 320 480');
        document.body.append(board, root);

        ui.root = root;
        ui.time = root.querySelector('.btp-time');
        ui.status = root.querySelector('.btp-status');
        ui.tiles = [...root.querySelectorAll('.btp-tile')];
        ui.values = [...root.querySelectorAll('.btp-value')];
        ui.train = root.querySelector('.btp-train');
        ui.training = board;
        ui.train.addEventListener('click', toggleTraining);
        root.querySelector('.btp-reset').addEventListener('click', requestReset);
        document.addEventListener('pointermove', e => {
            pointer = root.contains(e.target) ? null : { x: e.clientX, y: e.clientY };
        }, { passive: true });
    }

    function setText(element, text) {
        if (element.textContent !== text) element.textContent = text;
    }

    function formatTime(ms, withMillis = true) {
        const total = Math.floor(ms);
        const pad = (n, size) => String(n).padStart(size, '0');
        const hours = Math.floor(total / 3600000);
        const minutes = Math.floor(total / 60000) % 60;
        const seconds = Math.floor(total / 1000) % 60;
        return (hours ? `${hours}:${pad(minutes, 2)}` : `${minutes}`)
            + `:${pad(seconds, 2)}`
            + (withMillis ? `.${pad(total % 1000, 3)}` : '');
    }

    function statusText(allEarned) {
        if (!game) return gaveUp() ? "Can't read the game, timer is off" : 'Loading game';
        if (training) return trainingStatus();
        switch (run.phase) {
            case 'ready': return 'Starts when round 1 begins';
            case 'stale': return 'Old progress found, reset to start';
            case 'finished': return 'Final time';
        }
        if (allEarned) return 'Open Achievements to stop the clock';
        return game.layout() === 'FieldLayout' ? `Round ${game.roundsCleared() + 1}` : 'In menu';
    }

    function tileText(achievement, earned, progress) {
        if (earned) {
            const split = run.splits?.[achievement.id];
            return split === undefined ? 'Done' : formatTime(split, false);
        }
        if (!achievement.progress) return '0 moves';
        const [current, target] = achievement.progress(progress);
        return `${Math.min(current, target)}/${target}`;
    }

    function render(save) {
        const allEarned = !save.earned.includes(false);
        const progress = {
            pigs: save.pigs,
            roundsCleared: game ? game.roundsCleared() : 0,
            pigMoves: game && game.layout() === 'FieldLayout' ? game.pigMoves() : 0,
        };

        const elapsed = run.start === undefined ? 0 : (run.end ?? now()) - run.start;
        setText(ui.time, training ? 'Training' : formatTime(elapsed));
        setText(ui.status, statusText(allEarned));
        ui.root.dataset.phase = training ? 'training'
            : run.phase === 'running' && allEarned ? 'stop-now' : run.phase;

        const askFirst = !training && run.phase === 'running' && performance.now() < confirmEndRun;
        setText(ui.train, askFirst ? 'Click again to end run' : `Training: ${training ? 'on' : 'off'}`);

        ACHIEVEMENTS.forEach((a, i) => {
            ui.tiles[i].classList.toggle('btp-earned', save.earned[i]);
            setText(ui.values[i], tileText(a, save.earned[i], progress));
        });
    }

    // ---------------------------------------------------------------- main

    const gaveUp = () => performance.now() > 30000;

    function tick() {
        requestAnimationFrame(tick);
        game ??= connectToGame();
        const save = readSave();
        if (game && !training) updateRun(save);
        drawPlan();
        render(save);
    }

    function main() {
        buildOverlay();
        tick();
    }

    finishReset();
    run = loadRun();
    if (document.body) main();
    else document.addEventListener('DOMContentLoaded', main);
})();
