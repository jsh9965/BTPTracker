// Block The Pig Tracker
//
// Timing rule: the clock starts when round 1 begins and stops when the
// achievement menu is opened with all eight achievements collected.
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
    let game = null;

    function connectToGame() {
        const runtime = window.cr_getC2Runtime?.();
        if (!runtime) return null;

        const isObject = v => v !== null && typeof v === 'object';
        const sheets = Object.values(runtime).find(v => isObject(v) && v.FieldEvents && v.MenuEvents);
        const layoutKey = Object.keys(runtime).find(k => isObject(runtime[k]) && LAYOUTS.includes(runtime[k].name));
        if (!sheets || !layoutKey) return null;

        const findVariable = (sheet, name) => Object.values(sheet)
            .filter(Array.isArray).flat()
            .find(v => isObject(v) && v.name === name && typeof v.data === 'number');
        const level = findVariable(sheets.FieldEvents, 'LevelId');
        const moves = findVariable(sheets.FieldEvents, 'StepCount');
        const menuOpen = findVariable(sheets.MenuEvents, 'ShowAchievements');
        if (!level || !moves || !menuOpen) return null;

        return {
            layout: () => runtime[layoutKey]?.name,
            roundsCleared: () => level.data,        // resets to 0 when the pig escapes
            pigMoves: () => moves.data,             // resets to 0 each round
            achievementMenuOpen: () => menuOpen.data === 1,
        };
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
            <button type="button" class="btp-reset">Reset run</button>`;
        document.body.appendChild(root);

        ui.root = root;
        ui.time = root.querySelector('.btp-time');
        ui.status = root.querySelector('.btp-status');
        ui.tiles = [...root.querySelectorAll('.btp-tile')];
        ui.values = [...root.querySelectorAll('.btp-value')];
        root.querySelector('.btp-reset').addEventListener('click', requestReset);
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
        setText(ui.time, formatTime(elapsed));
        setText(ui.status, statusText(allEarned));
        ui.root.dataset.phase = run.phase === 'running' && allEarned ? 'stop-now' : run.phase;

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
        if (game) updateRun(save);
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
