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
//
// Recording is off unless turned on in settings. It copies the game's canvas and
// sound inside the page, so it needs no permission.

(() => {
    'use strict';

    const SAVE_PREFIX = 'btp_';              // every key the game writes starts with this
    const RUN_KEY = 'btptracker_run';        // the current run, so a refresh does not lose it
    const RESET_KEY = 'btptracker_reset';    // set by Reset, acted on at the next page load
    const TRAINING_KEY = 'btptracker_training';    // per tab, so a new tab starts with it off
    const RECORD_KEY = 'btptracker_record';        // these two are kept between tabs and resets
    const TARGET_KEY = 'btptracker_target';        // in milliseconds
    const TAB_KEY = 'btptracker_tab';              // names this tab's part of the video storage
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

    async function requestReset() {
        await finishSaving();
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
            if (run.phase === 'finished') finishSaving();
            else discardVideo();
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
            run = { phase: 'running', start: now(), end: null, splits: {}, parts: null };
            if (canRecord()) run.parts = recording?.start ? [recording.start] : [];
            storeRun();
        }
        if (run.phase !== 'running') return;

        // Also picks the video up again after a refresh.
        if (settings.record && run.parts && !recording) startRecording();

        ACHIEVEMENTS.forEach((a, i) => {
            if (save.earned[i] && !(a.id in run.splits)) {
                run.splits[a.id] = now() - run.start;
                storeRun();
            }
        });
        if (!save.earned.includes(false) && game.layout() === 'MenuLayout' && game.achievementMenuOpen()) {
            run.phase = 'finished';
            run.end = now();
            if (recording) {
                run.target = settings.target;
                run.saveDue = isUnderTarget();
            }
            storeRun();
            if (recording) finishRecording();
        }
    }

    const isUnderTarget = () => !run.target || run.end - run.start < run.target;

    // ----------------------------------------------------------- recording

    // The video looks like the tab: the game in the middle and the panel at the
    // top right. The game is its own canvas, and the panel is drawn from the
    // page. Filming starts on the way into round 1 and ends just after the clock
    // stops.
    //
    // A refresh ends the file being filmed, so each page load films a part of
    // its own and the parts are joined at the end. Until then they are kept in
    // the browser's storage, under the tab that filmed them.

    const settings = {
        record: localStorage.getItem(RECORD_KEY) === '1',
        target: Number(localStorage.getItem(TARGET_KEY)) || null,
    };

    // One of the pages that embed the game hides the panel, and a video without a
    // time is no use.
    const canRecord = () => settings.record && ui.time.offsetWidth > 0;

    const FPS = 30;
    const FILM_WIDTH = 1280;
    const FILM_HEIGHT = 720;
    const GAME_WIDTH = 480;
    const GAME_LEFT = (FILM_WIDTH - GAME_WIDTH) / 2;
    const VIDEO_TYPES = [
        'video/mp4;codecs=avc1.4D401F,mp4a.40.2',
        'video/mp4',
        'video/webm;codecs=vp9,opus',
        'video/webm',
    ];
    const VIDEO_TYPE = VIDEO_TYPES.find(type => MediaRecorder.isTypeSupported(type));
    const POINTER = new Path2D('M0 0V20L5 15.5L8.5 23L12 21.5L8.5 14H15Z');

    let recording = null;       // the part being filmed
    let saving = null;          // promise, from the end of a run until its video is done
    let endNow = null;          // ends the last few seconds early
    let video = null;           // the finished video
    const filmed = new Map();   // start -> pieces, for every part filmed since the page loaded

    const newCanvas = (width, height) => Object.assign(document.createElement('canvas'), { width, height });
    const film = newCanvas(FILM_WIDTH, FILM_HEIGHT);
    const pen = film.getContext('2d', { alpha: false });
    const picture = newCanvas(GAME_WIDTH, FILM_HEIGHT);     // the game as it last looked
    const picturePen = picture.getContext('2d', { alpha: false });
    const panel = newCanvas(FILM_WIDTH, FILM_HEIGHT);       // the panel, without the time
    const panelPen = panel.getContext('2d');
    let panelDrawn = '';        // what it shows, to skip needless redraws

    // The game sends its sound straight to the speakers, so listen in from there.
    let sound = null;
    const connect = AudioNode.prototype.connect;
    AudioNode.prototype.connect = function (target, ...rest) {
        const result = connect.call(this, target, ...rest);
        if (target instanceof AudioDestinationNode && target.context instanceof AudioContext) {
            sound ??= target.context.createMediaStreamDestination();
            if (sound.context === target.context) connect.call(this, sound);
        }
        return result;
    };

    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

    async function startRecording() {
        stopFilming();
        const mine = recording = { created: performance.now(), start: null, lastFrame: 0 };

        // Browsers keep sound off until the first click, which may be this one.
        // A sound track that never plays would hold up the video, so leave it out.
        if (sound?.context.state === 'suspended') await Promise.race([sound.context.resume(), wait(500)]);
        if (recording !== mine) return;

        try {
            mine.stream = film.captureStream();
            mine.hasSound = sound?.context.state === 'running';
            if (mine.hasSound) mine.stream.addTrack(sound.stream.getAudioTracks()[0]);
            mine.recorder = new MediaRecorder(mine.stream, {
                mimeType: VIDEO_TYPE,
                videoBitsPerSecond: 1000000,            // about 10 MB per minute
                videoKeyFrameIntervalDuration: 1000,    // hand over a piece every second
            });
            mine.recorder.ondataavailable = e => keepPiece(mine, e.data);
            mine.recorder.onerror = () => {
                if (recording === mine) run.phase === 'finished' ? stopFilming() : discardVideo();
            };
            watchGame(mine);
        } catch (error) {
            console.warn('BTPTracker could not record:', error);
            discardVideo();
        }
    }

    // Called once there is a first picture, so the start time is exact.
    function startPart(mine) {
        mine.start = Math.round(now());
        filmed.set(mine.start, []);
        if (run.parts) {
            run.parts.push(mine.start);
            storeRun();
        }
        mine.recorder.start(1000);
    }

    function stopFilming() {
        const old = recording;
        recording = null;
        if (old?.recorder && old.recorder.state !== 'inactive') old.recorder.stop();
        old?.stream?.getVideoTracks()[0].stop();
        old?.stopWatching?.();
    }

    function discardVideo() {
        if (!recording && !run.parts) return;
        stopFilming();
        if (run.parts) {
            run.parts = null;
            storeRun();
        }
        filmed.clear();
        store('readwrite', pieces => pieces.delete(allOf(TAB))).catch(warnStorage);
    }

    // Films a few more seconds, so the video shows the final time.
    function finishRecording() {
        const early = new Promise(resolve => { endNow = resolve; });
        saving = Promise.race([wait(3000), early]).then(async () => {
            const { recorder } = recording ?? {};
            const stopped = recorder?.state === 'recording'
                && new Promise(resolve => recorder.addEventListener('stop', resolve));
            stopFilming();
            await stopped;
            await makeVideo();
        });
    }

    // Ends those last seconds early if they are still running. Reset waits for
    // this, so resetting right after a run does not lose its video.
    function finishSaving() {
        endNow?.();
        return saving && Promise.race([saving, wait(20000)]);
    }

    async function makeVideo() {
        const parts = await Promise.all(run.parts.map(async start => {
            const pieces = filmed.get(start) ?? await store('readonly', all => all.getAll(allOf(TAB, start))).catch(warnStorage);
            return { start, blob: new Blob(pieces, { type: VIDEO_TYPE }) };
        }));
        let blobs = parts.map(part => part.blob).filter(blob => blob.size > 0);
        if (blobs.length > 1) {
            const joined = await joinParts(parts).catch(error => console.warn('BTPTracker could not join the video:', error));
            if (joined) blobs = [joined];
        }
        if (blobs.length === 0) {
            run.parts = null;
            return;
        }

        const time = formatTime(run.end - run.start).replaceAll(':', 'm').replace(/^(\d+)m(\d+)m/, '$1h$2m');
        const date = new Date(run.end).toLocaleDateString('sv');        // 2026-12-31
        const extension = VIDEO_TYPE.includes('mp4') ? 'mp4' : 'webm';
        video = {
            saved: false,
            files: blobs.map((blob, i) => ({
                url: URL.createObjectURL(blob),
                name: `Block the Pig ${time}s ${date}${blobs.length > 1 ? ` part ${i + 1}` : ''}.${extension}`,
            })),
        };
        if (run.saveDue) saveVideo();
    }

    function saveVideo() {
        for (const { url, name } of video.files) {
            const link = document.createElement('a');
            link.href = url;
            link.download = name;
            link.click();
        }
        video.saved = true;
        run.saveDue = false;
        storeRun();
    }

    // ------------------------------------------------------- video storage

    // One entry per second of video, under [tab, start of the part, time].
    const TAB = sessionStorage.getItem(TAB_KEY) ?? crypto.randomUUID();
    const allOf = (...key) => IDBKeyRange.bound(key, [...key, []]);
    const warnStorage = error => console.warn('BTPTracker could not use the video storage:', error);
    let database = null;

    async function store(mode, work) {
        database ??= new Promise((resolve, reject) => {
            const opening = indexedDB.open('btptracker', 1);
            opening.onupgradeneeded = () => opening.result.createObjectStore('video');
            opening.onsuccess = () => resolve(opening.result);
            opening.onerror = () => reject(opening.error);
        });
        const transaction = (await database).transaction('video', mode);
        const request = work(transaction.objectStore('video'));
        return new Promise((resolve, reject) => {
            transaction.oncomplete = () => resolve(request.result);
            transaction.onabort = () => reject(transaction.error);
        });
    }

    function keepPiece(mine, piece) {
        const pieces = filmed.get(mine.start);
        if (!pieces || piece.size === 0) return;
        pieces.push(piece);
        store('readwrite', all => all.put(piece, [TAB, mine.start, now()])).catch(warnStorage);
    }

    // Closing a tab leaves its video behind, so clear those out on the next
    // visit. A tab holds a lock while it is open. It lets go for a moment when it
    // is refreshed, so leave anything filmed in the last minute.
    async function cleanStorage() {
        sessionStorage.setItem(TAB_KEY, TAB);
        navigator.locks.request('btptracker ' + TAB, () => new Promise(() => {}));
        if (!(await indexedDB.databases()).some(({ name }) => name === 'btptracker')) return;

        const { held } = await navigator.locks.query();
        const lastPiece = new Map();
        for (const [tab, start, time] of await store('readonly', all => all.getAllKeys())) {
            lastPiece.set(JSON.stringify([tab, start]), time);
        }
        for (const [key, time] of lastPiece) {
            const [tab, start] = JSON.parse(key);
            const unused = tab === TAB
                ? start < performance.timeOrigin && !run.parts?.includes(start)
                : time < now() - 60000 && !held.some(({ name }) => name === 'btptracker ' + tab);
            if (unused) await store('readwrite', all => all.delete(allOf(tab, start)));
        }
    }

    // ------------------------------------------------------- joining parts

    // An MP4 from the browser is a header (moov) followed by one fragment per
    // second: a list of frames (moof) and their data (mdat). To join parts, put
    // all their fragments behind one header, each moved to its place in time. The
    // last picture before a refresh stays up until the next part starts, so the
    // video runs as long as the clock did.

    const typeAt = (view, at) => String.fromCharCode(...[4, 5, 6, 7].map(i => view.getUint8(at + i)));

    // Finds boxes by path, for example 'trak', 'mdia', 'mdhd'. Returns their positions.
    function findBoxes(view, start, end, [type, ...inside]) {
        const found = [];
        for (let at = start; at + 8 <= end && view.getUint32(at) >= 8; at += view.getUint32(at)) {
            if (typeAt(view, at) !== type) continue;
            if (inside.length) found.push(...findBoxes(view, at + 8, at + view.getUint32(at), inside));
            else found.push(at);
        }
        return found;
    }

    async function readPart({ start, blob }) {
        const read = async (from, to) => new DataView(await blob.slice(from, to).arrayBuffer());
        const part = { start, tracks: [], fragments: [] };
        for (let at = 0; at + 8 <= blob.size;) {
            let view = await read(at, at + 16384);
            const size = view.getUint32(0);
            const type = typeAt(view, 0);
            if (size < 8 || at + size > blob.size) break;       // cut off by the refresh
            if (view.byteLength < size + 8 && type !== 'mdat') view = await read(at, at + size + 8);

            if (type === 'moov') {
                part.header = blob.slice(0, at + size);
                part.tracks = findBoxes(view, 0, size, ['moov', 'trak']).map(trak => {
                    const inTrack = (...path) => findBoxes(view, trak + 8, trak + view.getUint32(trak), path)[0];
                    const long = box => (view.getUint8(box + 8) === 1 ? 28 : 20);       // version 1 has 64-bit dates
                    const [tkhd, mdhd, hdlr] = [inTrack('tkhd'), inTrack('mdia', 'mdhd'), inTrack('mdia', 'hdlr')];
                    const stsd = inTrack('mdia', 'minf', 'stbl', 'stsd');
                    return {
                        id: view.getUint32(tkhd + long(tkhd)),
                        kind: view.getUint32(hdlr + 16),
                        isVideo: typeAt(view, hdlr + 12) === 'vide',
                        timescale: view.getUint32(mdhd + long(mdhd)),
                        format: new Uint8Array(view.buffer, stsd, view.getUint32(stsd)).join(),
                    };
                });
            }
            if (type !== 'moof') {
                at += size;
                continue;
            }
            const next = at + size;
            const dataEnd = view.byteLength >= size + 8 ? next + view.getUint32(size) : Infinity;
            if (dataEnd > blob.size) break;
            part.fragments.push({ moof: new DataView(view.buffer.slice(0, size)), mdat: blob.slice(next, dataEnd) });
            at = dataEnd;
        }
        return part;
    }

    // Returns null if the parts do not fit together. They are then saved as they are.
    async function joinParts(blobs) {
        const parts = (await Promise.all(blobs.map(readPart))).filter(part => part.fragments.length > 0);
        if (parts.length === 0) return null;
        const main = parts.find(part => part.tracks.length === Math.max(...parts.map(p => p.tracks.length)));
        const ends = new Map();         // track -> { time, setLastDuration }, where it has got to
        const output = [main.header];
        let count = 0;

        for (const part of parts) {
            const shifts = new Map();   // track -> how far to move this part
            for (const { moof, mdat } of part.fragments) {
                moof.setUint32(findBoxes(moof, 8, moof.byteLength, ['mfhd'])[0] + 12, ++count);
                for (const traf of findBoxes(moof, 8, moof.byteLength, ['traf'])) {
                    const [tfhd, tfdt, trun, extra] = ['tfhd', 'tfdt', 'trun']
                        .flatMap(type => findBoxes(moof, traf + 8, traf + moof.getUint32(traf), [type]));
                    const own = part.tracks.find(track => track.id === moof.getUint32(tfhd + 12));
                    const track = main.tracks.find(t => t.kind === own.kind);
                    const flags = moof.getUint32(trun + 8) & 0xffffff;
                    const long = moof.getUint8(tfdt + 8) === 1;
                    if (extra !== undefined || !long || !(flags & 0x100)
                        || track?.format !== own.format || track.timescale !== own.timescale) return null;

                    let time = Number(moof.getBigUint64(tfdt + 12));
                    const end = ends.get(track);
                    if (!shifts.has(track)) {
                        const place = Math.round((part.start - parts[0].start) / 1000 * track.timescale);
                        shifts.set(track, Math.max(place, (end?.time ?? 0) - time));
                        if (end && track.isVideo) end.stretchTo(time + shifts.get(track));
                    }
                    time += shifts.get(track);
                    moof.setBigUint64(tfdt + 12, BigInt(time));
                    moof.setUint32(tfhd + 12, track.id);

                    const frames = moof.getUint32(trun + 12);
                    const first = trun + 16 + (flags & 0x1 ? 4 : 0) + (flags & 0x4 ? 4 : 0);
                    const step = 4 * [0x100, 0x200, 0x400, 0x800].filter(flag => flags & flag).length;
                    for (let i = 0; i < frames; i++) time += moof.getUint32(first + i * step);
                    const last = first + (frames - 1) * step;
                    ends.set(track, {
                        time,
                        stretchTo: to => moof.setUint32(last, moof.getUint32(last) + to - time),
                    });
                }
                output.push(moof, mdat);
            }
        }
        return new Blob(output, { type: VIDEO_TYPE });
    }

    // ------------------------------------------------------------- filming

    // The game's canvas reads as black once it has been shown on screen, and the
    // game only draws again when something moves. So copy it every time it draws,
    // as soon as it is done and before the browser shows it.
    function watchGame(mine) {
        const canvas = document.getElementById('c2canvas');
        mine.copyGame = () => {
            picturePen.drawImage(canvas, 0, 0, GAME_WIDTH, FILM_HEIGHT);
            mine.hasPicture = true;
        };
        const gl = canvas.getContext('webgl') ?? canvas.getContext('webgl2');
        if (!gl) return;        // without WebGL the canvas can be read at any time

        const { drawElements } = gl;
        let copying = false;
        gl.drawElements = (...args) => {
            if (!copying) {
                copying = true;
                queueMicrotask(() => {
                    copying = false;
                    mine.copyGame();
                });
            }
            return drawElements.apply(gl, args);
        };
        mine.stopWatching = () => delete gl.drawElements;
    }

    function filmFrame() {
        const time = performance.now();
        if (!recording?.recorder || time - recording.lastFrame < 1000 / FPS - 5) return;
        if (!recording.stopWatching) recording.copyGame();
        if (!recording.hasPicture) return;
        if (!recording.start) startPart(recording);
        recording.lastFrame = time;

        pen.fillStyle = '#000000';
        pen.fillRect(0, 0, FILM_WIDTH, FILM_HEIGHT);
        pen.drawImage(picture, GAME_LEFT, 0);
        filmPanel();
        if (pointer) filmPointer();
    }

    // The mouse pointer is not part of the page either.
    function filmPointer() {
        const box = document.getElementById('c2canvas').getBoundingClientRect();
        const scale = FILM_HEIGHT / box.height;
        pen.save();
        pen.translate(GAME_LEFT + (pointer.x - box.left) * scale, (pointer.y - box.top) * scale);
        pen.lineWidth = 3;
        pen.strokeStyle = '#000000';
        pen.stroke(POINTER);
        pen.fillStyle = '#ffffff';
        pen.fill(POINTER);
        pen.restore();
    }

    // Everything is drawn where the page has it, in the page's own style, and
    // scaled up to fill the space beside the game.
    function filmPanel() {
        const box = ui.root.getBoundingClientRect();
        const scale = Math.min((GAME_LEFT - 24) / box.width, (FILM_HEIGHT - 24) / box.height);
        const place = [scale, 0, 0, scale, FILM_WIDTH - 12 - box.right * scale, 12 - box.top * scale];

        const images = ui.tiles.map(tile => tile.querySelector('img'));
        const texts = ui.root.querySelectorAll('.btp-status, .btp-name, .btp-value, .btp-train, .btp-reset');
        const look = JSON.stringify([place, ui.root.dataset.phase, [...texts].map(e => e.textContent),
            ui.tiles.map(tile => tile.className), images.map(image => image.naturalWidth)]);
        if (look !== panelDrawn) {
            panelDrawn = look;
            panelPen.resetTransform();
            panelPen.clearRect(0, 0, FILM_WIDTH, FILM_HEIGHT);
            panelPen.setTransform(...place);
            const background = panelPen.createLinearGradient(0, box.top, 0, box.bottom);
            background.addColorStop(0, '#2f64ad');      // as in styles.css
            background.addColorStop(1, '#1b4485');
            drawBox(ui.root, background);
            ui.root.querySelectorAll('.btp-body, .btp-train, .btp-gear, .btp-reset').forEach(e => drawBox(e));
            ui.root.querySelectorAll('.btp-gear circle').forEach(drawCircle);
            images.filter(image => image.naturalWidth > 0).forEach(drawIcon);
            texts.forEach(e => drawText(panelPen, e));
        }
        pen.drawImage(panel, 0, 0);
        pen.setTransform(...place);
        drawText(pen, ui.time);
        pen.resetTransform();
    }

    function drawBox(element, fill) {
        const style = getComputedStyle(element);
        const box = element.getBoundingClientRect();
        const line = parseFloat(style.borderTopWidth);
        const radius = Math.max(parseFloat(style.borderTopLeftRadius) - line / 2, 0);
        panelPen.beginPath();
        panelPen.roundRect(box.x + line / 2, box.y + line / 2, box.width - line, box.height - line, radius);
        panelPen.fillStyle = fill ?? style.backgroundColor;
        panelPen.fill();
        if (line === 0) return;
        panelPen.lineWidth = line;
        panelPen.strokeStyle = style.borderTopColor;
        panelPen.stroke();
    }

    function drawCircle(circle) {
        const style = getComputedStyle(circle);
        const box = circle.ownerSVGElement.getBoundingClientRect();
        const scale = box.width / 24;
        panelPen.save();
        panelPen.beginPath();
        panelPen.arc(box.x + box.width / 2, box.y + box.height / 2, circle.r.baseVal.value * scale, 0, 2 * Math.PI);
        panelPen.setLineDash(circle.matches('.btp-teeth') ? [3.53 * scale] : []);
        panelPen.lineWidth = 3 * scale;
        panelPen.strokeStyle = style.color;
        panelPen.stroke();
        panelPen.restore();
    }

    function drawIcon(image) {
        const style = getComputedStyle(image);
        const box = image.getBoundingClientRect();
        panelPen.save();
        panelPen.filter = style.filter;
        panelPen.globalAlpha = style.opacity;
        panelPen.drawImage(image, box.x, box.y, box.width, box.height);
        panelPen.restore();
    }

    function drawText(target, element) {
        const style = getComputedStyle(element);
        const range = document.createRange();
        range.selectNodeContents(element);
        const box = range.getBoundingClientRect();
        target.save();
        target.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
        target.fillStyle = style.color;
        target.globalAlpha = style.opacity;
        target.textAlign = 'center';
        target.textBaseline = 'middle';
        target.fillText(element.textContent, box.x + box.width / 2, box.y + box.height / 2, element.clientWidth || undefined);
        target.restore();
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
            <div class="btp-rec"></div>
            <div class="btp-time"></div>
            <div class="btp-status"></div>
            <div class="btp-body">
                <div class="btp-grid">
                    ${ACHIEVEMENTS.map(a => `
                        <div class="btp-tile">
                            <img src="images/ach_${a.id}-sheet0.png" alt="">
                            <span class="btp-name">${a.name}</span>
                            <span class="btp-value"></span>
                        </div>`).join('')}
                </div>
                <div class="btp-settings">
                    <label><input type="checkbox" class="btp-record">Record runs</label>
                    <p>Saves a video when you finish. Discarded if you reset, train or close the tab.</p>
                    <label>Only save under<input type="text" class="btp-target" placeholder="mm:ss" autocomplete="off" spellcheck="false"></label>
                    <p class="btp-hint"></p>
                </div>
            </div>
            <div class="btp-row">
                <button type="button" class="btp-train" aria-pressed="${training}"></button>
                <button type="button" class="btp-gear" aria-label="Settings" aria-pressed="false">
                    <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="5.5"/><circle class="btp-teeth" cx="12" cy="12" r="9"/></svg>
                </button>
            </div>
            <button type="button" class="btp-reset">Reset run</button>
            <button type="button" class="btp-video" hidden></button>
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
        ui.rec = root.querySelector('.btp-rec');
        ui.video = root.querySelector('.btp-video');
        ui.record = root.querySelector('.btp-record');
        ui.target = root.querySelector('.btp-target');
        ui.hint = root.querySelector('.btp-hint');
        ui.train.addEventListener('click', toggleTraining);
        ui.video.addEventListener('click', saveVideo);
        ui.record.checked = settings.record;
        ui.target.value = settings.target ? formatTarget(settings.target) : '';
        ui.record.addEventListener('change', changeSettings);
        ui.target.addEventListener('input', changeSettings);
        ui.target.addEventListener('change', () => {
            if (settings.target) ui.target.value = formatTarget(settings.target);
        });
        ui.target.addEventListener('keydown', e => {
            if (e.key === 'Enter') ui.target.blur();
        });
        const gear = root.querySelector('.btp-gear');
        gear.addEventListener('click', () => {
            gear.setAttribute('aria-pressed', root.classList.toggle('btp-show-settings'));
        });
        root.querySelector('.btp-reset').addEventListener('click', requestReset);
        // The game cancels every mouse press it sees, and then the text field
        // cannot be clicked.
        root.addEventListener('mousedown', e => e.stopPropagation());
        document.addEventListener('pointermove', e => {
            pointer = root.contains(e.target) ? null : { x: e.clientX, y: e.clientY };
        }, { passive: true });
        document.addEventListener('pointerdown', e => {
            if (!canRecord() || training || !game || root.contains(e.target)) return;
            if (run.phase === 'ready') {
                // Start filming on the way into round 1, so the video shows the
                // start. After a long wait in the menu, start the video over.
                if (!recording || performance.now() - recording.created > 20000) startRecording();
            } else if (run.phase === 'running' && recording && !recording.hasSound) {
                // After a refresh, sound only comes back with a click. Film a new
                // part from there, because a part cannot gain sound halfway.
                const silent = recording;
                sound?.context.resume().then(() => {
                    if (recording === silent && silent.start && run.phase === 'running') startRecording();
                });
            }
        }, { capture: true, passive: true });
    }

    // Reads 23:45, 1:02:03 or 23:45.678. Returns null for anything else.
    function parseTime(text) {
        const match = text.trim().match(/^(?:(\d+):)?(\d+):(\d\d?(?:\.\d+)?)$/);
        if (!match) return null;
        const [, hours = 0, minutes, seconds] = match;
        return Math.round((hours * 3600 + minutes * 60 + Number(seconds)) * 1000) || null;
    }

    const formatTarget = ms => formatTime(ms).replace(/\.000$/, '');

    function changeSettings() {
        settings.record = ui.record.checked;
        settings.target = parseTime(ui.target.value);
        localStorage.setItem(RECORD_KEY, settings.record ? '1' : '0');
        localStorage.setItem(TARGET_KEY, settings.target ?? '');
        if (!settings.record && run.phase !== 'finished') discardVideo();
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
            case 'finished':
                if (!run.target) return 'Final time';
                return `Final time, ${isUnderTarget() ? 'under' : 'not under'} ${formatTarget(run.target)}`;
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

        // Say so when a run will not have a video although recording is on, for
        // example when it was turned on during the run.
        const missed = settings.record && !training && !run.parts && ['running', 'finished'].includes(run.phase);
        setText(ui.rec, recording ? 'REC' : missed ? 'NO REC' : '');
        ui.rec.toggleAttribute('data-on', recording !== null);
        ui.video.hidden = training || !video;
        setText(ui.video, video?.saved ? 'Save video again' : 'Save video');

        const unclear = ui.target.value.trim() !== '' && !settings.target;
        ui.target.disabled = !settings.record;
        ui.hint.toggleAttribute('data-unclear', unclear);
        setText(ui.hint, unclear ? 'Write it like 23:45 or 1:02:03.'
            : settings.target ? 'You can still save slower runs by hand.' : 'Leave empty to save every run.');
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
        filmFrame();
    }

    function main() {
        buildOverlay();
        tick();
        cleanStorage().catch(warnStorage);
        // Refreshed after finishing: the video is still in storage.
        if (run.phase === 'finished' && run.parts) saving = makeVideo();
    }

    finishReset();
    run = loadRun();
    if (document.body) main();
    else document.addEventListener('DOMContentLoaded', main);
})();
