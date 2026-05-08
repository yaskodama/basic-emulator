const textScreen = document.getElementById('textScreen');
const canvas = document.getElementById('canvas');
const ctx = canvas.getContext('2d');
ctx.lineWidth = 2;
const screenEl = document.getElementById('screen');

const maxRows = 25;
const maxCols = 80;
const historySize = maxRows * 5;  // 5 screens of scrollback
let buffer = Array.from({length: historySize}, () => '');
let program = [];
let variables = {};
let cursorRow = 0;
let cursorCol = 0;
let viewOffset = 0;  // index of first visible row in buffer

// Emacs-mode state
let emacsMode = false;
let emacsLines = [''];
let emacsRow = 0;
let emacsCol = 0;
let emacsViewOffset = 0;
let emacsKill = '';
let emacsPrefix = null;
let emacsMessage = '';
let emacsFilename = null;
let emacsModified = false;
let emacsMark = null;            // {row, col} or null
let emacsShowLineNumbers = false;
let emacsPromptState = null;     // {prompt, buffer, callback} or null
let emacsHelpVisible = false;    // split-window help on/off
let emacsHelpScroll = 0;
let emacsHelpRow = 0;            // active line in help window
let emacsActiveWindow = 'editor'; // 'editor' | 'help'
let emacsCompletions = null;     // array of candidate strings while M-x completion is showing
const emacsHelpText = [
    '=== EMACS-style editor key reference ===',
    '',
    'Movement:',
    '  C-f / Right     forward char       C-b / Left   backward char',
    '  C-m / Down      next line          C-p / Up     previous line',
    '  C-a / Home      beginning of line  C-e / End    end of line',
    '  PgUp / PgDn     scroll 10 lines',
    '',
    'Editing:',
    '  C-d / Del       delete char        C-h / BS     backward delete',
    '  C-k             kill line          C-y          yank',
    '  Enter           newline            char         insert',
    '',
    'File / window:',
    '  C-x C-s         save               C-x C-c      exit emacs',
    '  C-x 1           close this help window',
    '',
    'Quit / prefix:',
    '  C-g             cancel / quit prefix',
    '  ESC x           M-x command prompt (Alt-x also works)',
    '',
    'M-x commands:',
    '  set-mark-command   set mark at beginning of buffer',
    '  goto-line          jump to a specified line',
    '  set-line-number    toggle line number display',
    '  help               this help (toggle)',
    '',
    'Note: C-n is reserved by most browsers (new window),',
    'so we use C-m for next-line instead.'
];

function escapeHtml(s) {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function clampViewOffset() {
    if (cursorRow < viewOffset) viewOffset = cursorRow;
    if (cursorRow >= viewOffset + maxRows) viewOffset = cursorRow - maxRows + 1;
    if (viewOffset < 0) viewOffset = 0;
    const maxOffset = Math.max(0, buffer.length - maxRows);
    if (viewOffset > maxOffset) viewOffset = maxOffset;
}

function printScreen() {
    if (emacsMode) {
        renderEmacs();
        return;
    }
    if (debugMode) {
        renderDebug();
        return;
    }
    clampViewOffset();
    const lines = [];
    for (let i = 0; i < maxRows; i++) {
        const bufIdx = viewOffset + i;
        const padded = (buffer[bufIdx] || '').padEnd(maxCols, ' ').substring(0, maxCols);
        if (bufIdx === cursorRow) {
            const col = Math.max(0, Math.min(cursorCol, maxCols - 1));
            const before = padded.substring(0, col);
            const charAt = padded.substring(col, col + 1) || ' ';
            const after = padded.substring(col + 1);
            lines.push(escapeHtml(before) + '<span id="cursor">' + escapeHtml(charAt) + '</span>' + escapeHtml(after));
        } else {
            lines.push(escapeHtml(padded));
        }
    }
    textScreen.innerHTML = lines.join('\n');
}

function scrollUp() {
    // Discard the oldest buffer line; append a fresh blank at the bottom.
    buffer.shift();
    buffer.push('');
    if (viewOffset > 0) viewOffset--;
}

function moveCursorDown() {
    if (cursorRow >= historySize - 1) {
        scrollUp();
    } else {
        cursorRow++;
    }
}

function printLine(text = '') {
    const s = String(text).substring(0, maxCols);
    buffer[cursorRow] = s;
    moveCursorDown();
    cursorCol = 0;
    printScreen();
}

function placeTextAtCursor(text) {
    const truncated = String(text).substring(0, maxCols);
    buffer[cursorRow] = truncated;
    cursorCol = Math.min(truncated.length, maxCols - 1);
}

// Lowest row the cursor is allowed to reach: one row below the
// latest "Ok" prompt (the input row).  The empty area underneath
// stays unreachable.
function getInputBoundary() {
    for (let i = buffer.length - 1; i >= 0; i--) {
        if ((buffer[i] || '').trim() !== '') return Math.min(i + 1, historySize - 1);
    }
    return 0;
}

// Print the "Ok" prompt line.  After this the cursor naturally sits
// on the row directly below "Ok" (the input row), which is the
// lowest row the user is allowed to move to.
function printOkPrompt() {
    printLine('Ok');
}

function insertAtCursor(text) {
    const s = String(text);
    const line = (buffer[cursorRow] || '').padEnd(maxCols, ' ');
    buffer[cursorRow] = (line.substring(0, cursorCol) + s + line.substring(cursorCol)).substring(0, maxCols);
    cursorCol = Math.min(cursorCol + s.length, maxCols - 1);
    printScreen();
    screenEl.focus();
}

function executeCurrentLine() {
    const lineContent = (buffer[cursorRow] || '').trim();
    moveCursorDown();
    cursorCol = 0;
    const skipOk = handleCommand(lineContent);
    if (!skipOk) printOkPrompt();
}

function insertAndRun(text) {
    insertAtCursor(text);
    executeCurrentLine();
    printScreen();
    screenEl.focus();
}

function runHanoi() {
    loadProgram('hanoi.bas');
    executeProgram();
    screenEl.focus();
}

function parseLineParams(s) {
    let i = 0;
    function skipSpaces() { while (i < s.length && /\s/.test(s[i])) i++; }
    function tryChar(c) {
        skipSpaces();
        if (s[i] === c) { i++; return true; }
        return false;
    }
    function readExpr(stops) {
        // Read an expression up to a stop character at paren-depth 0,
        // or until the matching close-paren of the enclosing pair.
        let depth = 0;
        const start = i;
        while (i < s.length) {
            const c = s[i];
            if (c === '(') depth++;
            else if (c === ')') {
                if (depth === 0) break;
                depth--;
            } else if (depth === 0 && stops.indexOf(c) !== -1) break;
            i++;
        }
        return s.substring(start, i).trim();
    }

    skipSpaces();
    const hasParen1 = tryChar('(');
    const x1 = readExpr([',']);
    if (!tryChar(',')) return null;
    const y1 = readExpr(hasParen1 ? [')'] : ['-']);
    if (hasParen1) tryChar(')');
    skipSpaces();
    if (s[i] !== '-') {
        let color;
        if (tryChar(',')) {
            skipSpaces();
            const m = s.substring(i).match(/^(\w+)/);
            if (m) color = m[1];
        }
        return { x1, y1, color, single: true };
    }
    i++;
    skipSpaces();
    const hasParen2 = tryChar('(');
    const x2 = readExpr([',']);
    if (!tryChar(',')) return null;
    const y2 = readExpr(hasParen2 ? [')'] : [',']);
    if (hasParen2) tryChar(')');
    let color;
    if (tryChar(',')) {
        skipSpaces();
        const m = s.substring(i).match(/^(\w+)/);
        if (m) color = m[1];
    }
    return { x1, y1, x2, y2, color, single: false };
}

function drawLine(params, variables, arrays) {
    arrays = arrays || {};
    try {
        const p = parseLineParams(params);
        if (!p || !p.x1 || !p.y1 || (!p.single && (!p.x2 || !p.y2))) {
            printLine('Error: Syntax LINE(x1,y1)-(x2,y2),color or LINE(x,y),color');
            return;
        }
        const x1Val = evaluateExpression(p.x1, variables, arrays);
        const y1Val = evaluateExpression(p.y1, variables, arrays);
        if (p.single) {
            ctx.fillStyle = p.color || 'white';
            ctx.fillRect(x1Val, y1Val, 2, 2);
        } else {
            const x2Val = evaluateExpression(p.x2, variables, arrays);
            const y2Val = evaluateExpression(p.y2, variables, arrays);
            ctx.strokeStyle = p.color || 'white';
            ctx.beginPath();
            ctx.moveTo(x1Val, y1Val);
            ctx.lineTo(x2Val, y2Val);
            ctx.stroke();
        }
    } catch (e) {
        printLine(`Error in LINE: ${e.message}`);
    }
}

function drawCircle(params, variables, arrays) {
    arrays = arrays || {};
    const matchFull = params.match(/^\s*\(?(.+?),\s*(.+?)\)?\s*,\s*(.+?)(?:\s*,\s*(\w+))?\s*$/);
    const matchSingle = params.match(/^\s*\(?(.+?),\s*(.+?)\)?(?:\s*,\s*(\w+))?\s*$/);
    try {
        if (matchFull) {
            const [_, x, y, radius, color] = matchFull;
            const xVal = evaluateExpression(x.trim(), variables, arrays);
            const yVal = evaluateExpression(y.trim(), variables, arrays);
            const rVal = evaluateExpression(radius.trim(), variables, arrays);
            ctx.strokeStyle = color || 'white';
            ctx.beginPath();
            ctx.arc(xVal, yVal, rVal, 0, 2 * Math.PI);
            ctx.stroke();

        } else if (matchSingle) {
            const [_, x, y, color] = matchSingle;
            const xVal = evaluateExpression(x.trim(), variables, arrays);
            const yVal = evaluateExpression(y.trim(), variables, arrays);
            ctx.fillStyle = color || 'white';
            ctx.fillRect(xVal, yVal, 2, 2);
        } else {
            printLine('Error: Syntax CIRCLE(x,y),radius[,color] or CIRCLE(x,y)[,color]');
        }
    } catch (e) {
        printLine(`Error in CIRCLE: ${e.message}`);
    }
}

function clearScreen(mode) {
    if (mode === 1 || mode === 3) {
        buffer = Array.from({length: historySize}, () => '');
        cursorRow = 0;
        cursorCol = 0;
        viewOffset = 0;
        printScreen();
    }
    if (mode === 2 || mode === 3) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
}

function renumProgram() {
    program.sort((a,b)=>a.number-b.number).forEach((line, idx)=> line.number = (idx + 1) * 10);
    printLine('Program renumbered');
}

function evaluateExpression(expr, variables, arrays) {
    arrays = arrays || {};
    const tokens = expr.match(/\d+\.\d*|\.\d+|\d+|\w+|[\+\-\*\/\(\)]/g);
    if (!tokens) throw new Error('Invalid expression');

    let pos = 0;

    function parseExpression() {
        let value = parseTerm();
        while (tokens[pos] === '+' || tokens[pos] === '-') {
            const op = tokens[pos++];
            const term = parseTerm();
            if (op === '+') value += term;
            else value -= term;
        }
        return value;
    }

    function parseTerm() {
        let value = parseFactor();
        while (true) {
            const t = tokens[pos];
            if (t === '*' || t === '/') {
                pos++;
                const factor = parseFactor();
                if (t === '*') value *= factor;
                else value /= factor;
            } else if (typeof t === 'string' && t.toUpperCase() === 'MOD') {
                pos++;
                const factor = parseFactor();
                value = value % factor;
            } else {
                break;
            }
        }
        return value;
    }

    function parseFactor() {
        let token = tokens[pos++];
        if (token === '-') return -parseFactor();
        if (token === '+') return parseFactor();
        if (token === '(') {
            const value = parseExpression();
            if (tokens[pos++] !== ')') throw new Error('Expected ")"');
            return value;
        } else if (/^(\d+\.?\d*|\.\d+)$/.test(token)) {
            return parseFloat(token);
        } else if (/^[A-Za-z]\w*$/.test(token)) {
            // NAME(arg): either a built-in function call or an array access.
            if (tokens[pos] === '(') {
                pos++;
                const arg = parseExpression();
                if (tokens[pos++] !== ')') throw new Error('Expected ")"');
                const fname = token.toUpperCase();
                switch (fname) {
                    case 'INT':  return Math.trunc(arg);
                    case 'ABS':  return Math.abs(arg);
                    case 'SIN':  return Math.sin(arg);
                    case 'COS':  return Math.cos(arg);
                    case 'TAN':  return Math.tan(arg);
                    case 'SQR':  return Math.sqrt(arg);
                    case 'EXP':  return Math.exp(arg);
                    case 'LOG':  return Math.log(arg);
                    case 'SGN':  return Math.sign(arg);
                    case 'RND':  return Math.random() * arg;
                }
                if (arrays[token]) {
                    const idx = Math.trunc(arg);
                    if (idx < 0 || idx >= arrays[token].length) {
                        throw new Error(`Array index out of bounds: ${token}(${idx})`);
                    }
                    return arrays[token][idx];
                }
                throw new Error(`Unknown function or array: ${token}`);
            }
            if (variables[token] === undefined) throw new Error(`Undefined variable: ${token}`);
            return variables[token];
        } else {
            throw new Error(`Unexpected token: ${token}`);
        }
    }
    return parseExpression();
}

function ensureBasExt(filename) {
    return filename.toLowerCase().endsWith('.bas') ? filename : filename + '.bas';
}

function saveProgram(filename) {
    filename = ensureBasExt(filename);
    localStorage.setItem(filename, JSON.stringify(program));
    printLine(`Saved ${filename}`);
}

function loadProgram(filename) {
    filename = ensureBasExt(filename);
    const data = localStorage.getItem(filename);
    if (data) {
        program = JSON.parse(data);
        printLine(`Loaded ${filename}`);
    } else {
        printLine(`File not found: ${filename}`);
    }
}

function prettyFormatContent(s) {
    // Format outside string literals only (so comments inside strings stay intact).
    const parts = s.split(/("(?:[^"]|"")*")/);
    return parts.map((p, i) => {
        if (i % 2 === 1) return p;
        let r = p;
        r = r.replace(/,(\S)/g, ', $1');     // ensure space after comma
        r = r.replace(/  +/g, ' ');          // collapse multiple spaces
        return r;
    }).join('');
}

function prettyPrintProgram(prog) {
    if (!prog || prog.length === 0) {
        printLine('(empty)');
        return;
    }
    const sorted = prog.slice().sort((a, b) => a.number - b.number);
    const maxNum = sorted[sorted.length - 1].number;
    const numWidth = String(maxNum).length;
    let depth = 0;
    for (const line of sorted) {
        const content = (line.content || '').trim();
        if (/^NEXT\b/i.test(content)) depth = Math.max(0, depth - 1);
        const numStr = String(line.number).padStart(numWidth, ' ');
        const indent = '  '.repeat(depth);
        printLine(numStr + ' ' + indent + prettyFormatContent(content));
        if (/^FOR\b/i.test(content)) depth++;
    }
}

// Mutate the program array so each line's `content` carries the
// formatted, indented form.  Idempotent: running it on already-pretty
// content trims and re-applies the same indentation.
function prettifyProgram(prog) {
    if (!prog || prog.length === 0) return;
    prog.sort((a, b) => a.number - b.number);
    let depth = 0;
    for (const line of prog) {
        const content = (line.content || '').trim();
        if (/^NEXT\b/i.test(content)) depth = Math.max(0, depth - 1);
        const indent = '  '.repeat(depth);
        line.content = indent + prettyFormatContent(content);
        if (/^FOR\b/i.test(content)) depth++;
    }
}

function printHelp() {
    const helpText = [
        'Available commands:',
        'LIST                   - Display current program',
        'RUN ["filename"]       - Execute the program (or load + execute)',
        'DEBUG                  - Step through current program line by line',
        '                         (n=next, c=continue, q=quit)',
        'SAVE "filename"        - Save the program',
        'LOAD "filename"        - Load a saved program',
        'FILES                  - List saved program files',
        'NEW                    - Clear the current program',
        'RENUM                  - Renumber program lines',
        'CLS [n]                - Clear screen (1:text, 2:graphics, 3:both)',
        'LINE (x1,y1)-(x2,y2),color or LINE (x,y),color',
        '                       - Draw a line or point (expressions allowed)',
        'CIRCLE (x,y),radius,color or CIRCLE (x,y),color',
        '                       - Draw a circle or point (expressions allowed)',
        'variable = expression  - Assign expression result to variable',
        'VARS                   - List current variables',
        'UPPER                  - Convert program to uppercase',
        'EDIT <line number>     - Edit specified line directly',
        'PRITTY ["filename"|ALL]- Pretty-print program (current, file, or all)',
        'EMACS ["filename"]     - Open emacs-style editor (C-x C-s save, C-x C-c exit)',
        'HELP                   - Display this help message',
        '',
        'Program flow:',
        'IF cond THEN line# / IF cond THEN statement',
        '  cond uses =, <>, <, >, <=, >=',
        'GOTO line#             - Jump to line',
        'GOSUB line# / RETURN   - Subroutine call/return',
        'FOR var=a TO b / NEXT  - Counted loop (a, b can be expressions)',
        'DIM A(N)               - Declare 1-dimensional array (size N+1)',
        'RND(N)                 - Random number in [0, N) (use INT() for integer)',
        'INT/ABS/SIN/COS/SQR    - Math functions',
        'WAIT [seconds]         - Pause N seconds (default 1) then auto-resume',
        'END                    - Stop program',
        '',
        'Cursor: Arrow keys move freely on screen.',
        'Press Enter on any line to register/execute it.'
    ];
    helpText.forEach(line => printLine(line));
}

let runState = null;
let pendingTimer = null;

function executeProgram() {
    if (pendingTimer) {
        clearTimeout(pendingTimer);
        pendingTimer = null;
    }
    const sorted = program.slice().sort((a, b) => a.number - b.number);
    runState = {
        program: sorted,
        i: 0,
        variables: {},
        arrays: {},
        forStack: [],
        gosubStack: [],
        paused: false,
        error: null
    };
    runStep();
}

function runStep() {
    if (!runState) return;
    runState.paused = false;
    while (!runState.paused && !runState.error && runState.i < runState.program.length) {
        executeStatement(runState.program[runState.i].content.trim());
    }
    if (runState.error) {
        printLine(`Error: ${runState.error}`);
        runState = null;
    } else if (runState.i >= runState.program.length) {
        runState = null;
    }
    if (!runState) printOkPrompt();
    printScreen();
}

function interruptProgram() {
    if (pendingTimer) {
        clearTimeout(pendingTimer);
        pendingTimer = null;
    }
    let lineNum = null;
    if (runState && runState.program && runState.program.length > 0) {
        // Paused programs have advanced i past the WAIT that yielded
        // control, so look back one step to report the actual statement.
        const idx = Math.min(runState.program.length - 1, Math.max(0, runState.i - 1));
        lineNum = runState.program[idx].number;
    }
    runState = null;
    debugMode = false;
    debugCleanupAuto();
    printLine(lineNum !== null ? `Break in ${lineNum}` : 'Break');
    printOkPrompt();
    screenEl.focus();
}

let debugMode = false;
let debugViewOffset = 0;
let debugVarScroll = 0;
let debugInputMode = false;       // true while typing N for "s"
let debugInputBuffer = '';
let debugAutoSteps = 0;            // remaining auto-step count
let debugAutoTimer = null;

function debugCleanupAuto() {
    if (debugAutoTimer) { clearTimeout(debugAutoTimer); debugAutoTimer = null; }
    debugAutoSteps = 0;
    debugInputMode = false;
    debugInputBuffer = '';
}

function debugRunAutoStep() {
    debugAutoTimer = null;
    if (!debugMode || !runState || debugAutoSteps <= 0) {
        debugAutoSteps = 0;
        return;
    }
    debugAutoSteps--;
    debugStep();
    if (debugAutoSteps > 0 && debugMode && runState) {
        debugAutoTimer = setTimeout(debugRunAutoStep, 50);
    }
}

function formatVarValue(v) {
    if (typeof v === 'number') {
        if (Number.isInteger(v)) return String(v);
        return v.toFixed(3).replace(/0+$/, '').replace(/\.$/, '');
    }
    return String(v);
}

function endDebug() {
    const errMsg = (runState && runState.error) ? runState.error : null;
    runState = null;
    debugMode = false;
    debugCleanupAuto();
    if (errMsg) printLine(`Error: ${errMsg}`);
    printLine('--- DEBUG END ---');
    printOkPrompt();
}

function debugStep() {
    if (!runState) { debugMode = false; return; }
    if (runState.i >= runState.program.length || runState.error) {
        endDebug();
        return;
    }
    const entry = runState.program[runState.i];
    runState.paused = false;
    executeStatement((entry.content || '').trim());
    // Cancel any WAIT-driven setTimeout so the debugger keeps control.
    if (pendingTimer) {
        clearTimeout(pendingTimer);
        pendingTimer = null;
        runState.paused = false;
    }
    if (!runState || runState.error || runState.i >= runState.program.length) {
        endDebug();
        return;
    }
    // Visual debugger redraws via printScreen.
    printScreen();
}

function renderDebugProgram(lines, rowCount) {
    if (!runState || !runState.program || runState.program.length === 0) {
        for (let i = 0; i < rowCount; i++) lines.push(escapeHtml(''.padEnd(maxCols, ' ')));
        return;
    }
    const prog = runState.program;
    const currentIdx = runState.i;
    if (currentIdx >= 0 && currentIdx < prog.length) {
        if (currentIdx < debugViewOffset) debugViewOffset = currentIdx;
        if (currentIdx >= debugViewOffset + rowCount) debugViewOffset = currentIdx - rowCount + 1;
    }
    if (debugViewOffset < 0) debugViewOffset = 0;
    const maxNum = prog[prog.length - 1].number;
    const numWidth = String(maxNum).length;
    for (let i = 0; i < rowCount; i++) {
        const idx = debugViewOffset + i;
        if (idx >= prog.length) {
            lines.push(escapeHtml(''.padEnd(maxCols, ' ')));
            continue;
        }
        const line = prog[idx];
        const numStr = String(line.number).padStart(numWidth, ' ');
        const text = numStr + ' ' + (line.content || '').replace(/\s+$/, '');
        const padded = text.padEnd(maxCols, ' ').substring(0, maxCols);
        if (idx === currentIdx) {
            // Reverse video for the line about to be executed.
            lines.push('<span style="background:#BBBBBB;color:#000000">' + escapeHtml(padded) + '</span>');
        } else {
            lines.push(escapeHtml(padded));
        }
    }
}

function renderDebugVariables(lines, rowCount) {
    if (!runState) {
        for (let i = 0; i < rowCount; i++) lines.push(escapeHtml(''.padEnd(maxCols, ' ')));
        return;
    }
    const items = [];
    for (const [k, v] of Object.entries(runState.variables)) {
        items.push(`${k} = ${formatVarValue(v)}`);
    }
    for (const [k, arr] of Object.entries(runState.arrays || {})) {
        const preview = arr.slice(0, 5).map(formatVarValue).join(', ');
        const more = arr.length > 5 ? ', ...' : '';
        items.push(`${k}[${arr.length}] = [${preview}${more}]`);
    }
    if (debugVarScroll > Math.max(0, items.length - rowCount)) {
        debugVarScroll = Math.max(0, items.length - rowCount);
    }
    for (let i = 0; i < rowCount; i++) {
        const idx = debugVarScroll + i;
        const text = idx < items.length ? items[idx] : '';
        lines.push(escapeHtml(text.padEnd(maxCols, ' ').substring(0, maxCols)));
    }
}

function renderDebug() {
    const lines = [];
    renderDebugProgram(lines, 14);
    const lineNum = (runState && runState.i < runState.program.length)
        ? 'L' + runState.program[runState.i].number
        : 'end';
    lines.push(emacsModeBar('-- *Program*  ' + lineNum + '  '
        + (runState ? (runState.i + 1) + '/' + runState.program.length : '')));
    renderDebugVariables(lines, 8);
    const varCount = runState ? Object.keys(runState.variables).length : 0;
    const arrCount = runState ? Object.keys(runState.arrays || {}).length : 0;
    lines.push(emacsModeBar('-- *Variables*  ' + varCount + ' vars, ' + arrCount + ' arrays'));
    let echoText;
    if (debugInputMode) {
        echoText = ' Steps: ' + debugInputBuffer + '_';
    } else if (debugAutoSteps > 0) {
        echoText = ' (auto-running, ' + debugAutoSteps + ' step(s) left — q to abort)';
    } else {
        echoText = ' n=next  s=run N steps  c=continue  q=quit  ' + String.fromCharCode(0x2191) + '/i ' + String.fromCharCode(0x2193) + '/m=scroll vars';
    }
    lines.push(escapeHtml(echoText.padEnd(maxCols, ' ').substring(0, maxCols)));
    textScreen.innerHTML = lines.join('\n');
}

function gotoLine(target) {
    let idx;
    if (typeof target === 'string' && target.charAt(0) === '*') {
        // label like *DRAW: find the line whose content (after stripping
        // its line number) is exactly that label.
        const labelUp = target.toUpperCase();
        idx = runState.program.findIndex(l =>
            (l.content || '').trim().toUpperCase() === labelUp);
        if (idx < 0) {
            runState.error = `Undefined label: ${target}`;
            return;
        }
    } else {
        const num = typeof target === 'number' ? target : parseInt(target, 10);
        idx = runState.program.findIndex(l => l.number === num);
        if (idx < 0) {
            runState.error = `Undefined line: ${target}`;
            return;
        }
    }
    runState.i = idx;
}

function evaluateCondition(cond) {
    const m = cond.match(/^(.+?)\s*(<>|<=|>=|=|<|>)\s*(.+)$/);
    if (!m) {
        return evaluateExpression(cond, runState.variables, runState.arrays) !== 0;
    }
    const lhs = evaluateExpression(m[1].trim(), runState.variables, runState.arrays);
    const op = m[2];
    const rhs = evaluateExpression(m[3].trim(), runState.variables, runState.arrays);
    switch (op) {
        case '=':  return lhs === rhs;
        case '<>': return lhs !== rhs;
        case '<':  return lhs < rhs;
        case '>':  return lhs > rhs;
        case '<=': return lhs <= rhs;
        case '>=': return lhs >= rhs;
    }
    return false;
}

function executeStatement(line) {
    const upper = line.toUpperCase();

    const clsRunMatch = line.match(/^CLS(?:\s+(\d))?$/i);
    if (clsRunMatch) {
        clearScreen(clsRunMatch[1] ? parseInt(clsRunMatch[1]) : 1);
        runState.i++;
        return;
    }

    const waitMatch = line.match(/^WAIT(?:\s+(.+))?$/i);
    if (waitMatch) {
        let seconds = 1;
        if (waitMatch[1]) {
            try {
                seconds = evaluateExpression(waitMatch[1].trim(), runState.variables);
            } catch (e) {
                runState.error = e.message;
                return;
            }
        }
        runState.paused = true;
        runState.i++;
        if (pendingTimer) clearTimeout(pendingTimer);
        pendingTimer = setTimeout(() => {
            pendingTimer = null;
            if (runState && runState.paused) runStep();
        }, seconds * 1000);
        return;
    }

    if (upper === 'END') {
        runState.i = runState.program.length;
        return;
    }

    // A line that is just a label (e.g. "*DRAW") is a jump target;
    // executing it is a no-op, just advance to the next line.
    if (/^\*[A-Za-z]\w*$/.test(line)) {
        runState.i++;
        return;
    }

    const gotoMatch = line.match(/^GOTO\s+(\d+|\*[A-Za-z]\w*)$/i);
    if (gotoMatch) {
        const t = gotoMatch[1];
        gotoLine(/^\d+$/.test(t) ? parseInt(t, 10) : t);
        return;
    }

    const gosubMatch = line.match(/^GOSUB\s+(\d+|\*[A-Za-z]\w*)$/i);
    if (gosubMatch) {
        runState.gosubStack.push(runState.i + 1);
        const t = gosubMatch[1];
        gotoLine(/^\d+$/.test(t) ? parseInt(t, 10) : t);
        return;
    }

    if (upper === 'RETURN') {
        if (runState.gosubStack.length === 0) {
            runState.error = 'RETURN without GOSUB';
            return;
        }
        runState.i = runState.gosubStack.pop();
        return;
    }

    const ifMatch = line.match(/^IF\s+(.+?)\s+THEN\s+(.+)$/i);
    if (ifMatch) {
        const cond = ifMatch[1].trim();
        const action = ifMatch[2].trim();
        let condTrue;
        try {
            condTrue = evaluateCondition(cond);
        } catch (e) {
            runState.error = e.message;
            return;
        }
        if (condTrue) {
            if (/^\d+$/.test(action)) {
                gotoLine(parseInt(action, 10));
            } else if (/^\*[A-Za-z]\w*$/.test(action)) {
                gotoLine(action);
            } else {
                executeStatement(action);
            }
        } else {
            runState.i++;
        }
        return;
    }

    if (upper.startsWith('PRINT')) {
        let output = line.substring(5).trim();
        output = output.replace(/\"/g, '');
        output = output.replace(/\b[A-Za-z]\w*\b/g, match => runState.variables[match] !== undefined ? runState.variables[match] : match);
        printLine(output);
        runState.i++;
        return;
    }

    if (upper.startsWith('LINE')) {
        drawLine(line.substring(4).trim(), runState.variables, runState.arrays);
        runState.i++;
        return;
    }

    if (upper.startsWith('CIRCLE')) {
        drawCircle(line.substring(6).trim(), runState.variables, runState.arrays);
        runState.i++;
        return;
    }

    const dimMatch = line.match(/^DIM\s+([A-Za-z]\w*)\s*\(\s*(.+?)\s*\)\s*$/i);
    if (dimMatch) {
        const name = dimMatch[1];
        let size;
        try {
            size = evaluateExpression(dimMatch[2], runState.variables, runState.arrays);
        } catch (e) {
            runState.error = e.message;
            return;
        }
        runState.arrays[name] = new Array(Math.max(0, Math.trunc(size)) + 1).fill(0);
        runState.i++;
        return;
    }

    const forMatch = line.match(/^FOR\s+(\w+)\s*=\s*(.+?)\s+TO\s+(.+)$/i);
    if (forMatch) {
        const [_, variable, startExpr, endExpr] = forMatch;
        try {
            const startVal = evaluateExpression(startExpr.trim(), runState.variables, runState.arrays);
            const endVal = evaluateExpression(endExpr.trim(), runState.variables, runState.arrays);
            runState.variables[variable] = startVal;
            runState.forStack.push({ variable, end: endVal, lineIndex: runState.i });
        } catch (e) {
            runState.error = e.message;
            return;
        }
        runState.i++;
        return;
    }

    if (upper.startsWith('NEXT')) {
        if (runState.forStack.length === 0) {
            runState.error = 'NEXT without FOR';
            return;
        }
        const loop = runState.forStack[runState.forStack.length - 1];
        runState.variables[loop.variable] += 1;
        if (runState.variables[loop.variable] <= loop.end) {
            runState.i = loop.lineIndex + 1;
        } else {
            runState.forStack.pop();
            runState.i++;
        }
        return;
    }

    // Array element assignment: A(I) = expr
    const arrAssign = line.match(/^([A-Za-z]\w*)\s*\(\s*(.+?)\s*\)\s*=\s*(.+)$/);
    if (arrAssign) {
        const name = arrAssign[1];
        if (!runState.arrays[name]) {
            runState.error = `Undefined array: ${name}`;
            return;
        }
        try {
            const idx = Math.trunc(evaluateExpression(arrAssign[2], runState.variables, runState.arrays));
            const val = evaluateExpression(arrAssign[3], runState.variables, runState.arrays);
            if (idx < 0 || idx >= runState.arrays[name].length) {
                runState.error = `Array index out of bounds: ${name}(${idx})`;
                return;
            }
            runState.arrays[name][idx] = val;
        } catch (e) {
            runState.error = e.message;
            return;
        }
        runState.i++;
        return;
    }

    const varMatch = line.match(/^([A-Za-z]\w*)\s*=\s*(.+)$/);
    if (varMatch) {
        try {
            runState.variables[varMatch[1]] = evaluateExpression(varMatch[2], runState.variables, runState.arrays);
        } catch (e) {
            runState.error = e.message;
            return;
        }
        runState.i++;
        return;
    }

    runState.error = `Unknown command: ${line}`;
}

// handleCommand: returns true if "Ok" prompt should be skipped (e.g. EDIT places text on cursor row)
function handleCommand(command) {
    if (command === '') return false;

    const editMatch = command.match(/^EDIT\s+(\d+)$/i);
    if (editMatch) {
        const lineNum = parseInt(editMatch[1], 10);
        const lineToEdit = program.find(line => line.number === lineNum);
        if (lineToEdit) {
            placeTextAtCursor(`${lineToEdit.number} ${lineToEdit.content}`);
            return true;
        } else {
            printLine(`Line ${lineNum} not found.`);
            return false;
        }
    }

    const lineMatch = command.match(/^([0-9]+)\s*(.*)/);
    const clsMatch = command.match(/^CLS(\s+(\d))?$/i);
    const saveMatch = command.match(/^SAVE\s+"([^"]+)"$/i);
    const loadMatch = command.match(/^LOAD\s+"([^"]+)"$/i);
    const runMatch = command.match(/^RUN(?:\s+"([^"]+)")?$/i);
    const emacsMatch = command.match(/^EMACS(?:\s+"([^"]+)")?$/i);

    if (lineMatch) {
        const lineNumber = parseInt(lineMatch[1]);
        const lineContent = lineMatch[2];
        program = program.filter(line => line.number !== lineNumber);
        if (lineContent.trim() !== '') {
            program.push({ number: lineNumber, content: lineContent });
        }
    } else if (clsMatch) {
        const mode = clsMatch[2] ? parseInt(clsMatch[2]) : 1;
        clearScreen(mode);
    } else if (saveMatch) {
        saveProgram(saveMatch[1]);
    } else if (loadMatch) {
        loadProgram(loadMatch[1]);
    } else if (runMatch) {
        if (runMatch[1]) loadProgram(runMatch[1]);
        executeProgram();
        return true;
    } else if (command.toUpperCase() === 'DEBUG') {
        if (program.length === 0) {
            printLine('No program loaded.');
            return false;
        }
        const sorted = program.slice().sort((a, b) => a.number - b.number);
        prettifyProgram(sorted);
        runState = {
            program: sorted,
            i: 0,
            variables: {},
            arrays: {},
            forStack: [],
            gosubStack: [],
            paused: false,
            error: null
        };
        debugMode = true;
        debugViewOffset = 0;
        debugVarScroll = 0;
        return true;
    } else if (emacsMatch) {
        startEmacs(emacsMatch[1] || null);
        return true;
    } else if (/^PR[IE]TTY(\s+ALL|\s+"[^"]+")?$/i.test(command)) {
        const m = command.match(/^PR[IE]TTY(?:\s+(ALL)|\s+"([^"]+)")?$/i);
        if (m && m[1] && m[1].toUpperCase() === 'ALL') {
            const keys = Object.keys(localStorage).filter(k => !k.startsWith('__')).sort();
            keys.forEach(k => {
                printLine(`--- ${k} ---`);
                try {
                    const prog = JSON.parse(localStorage.getItem(k));
                    prettifyProgram(prog);
                    localStorage.setItem(k, JSON.stringify(prog));
                    prettyPrintProgram(prog);
                } catch (e) {
                    printLine('(invalid)');
                }
                printLine('');
            });
        } else if (m && m[2]) {
            const data = localStorage.getItem(m[2]);
            if (!data) {
                printLine(`File not found: ${m[2]}`);
            } else {
                try {
                    const prog = JSON.parse(data);
                    prettifyProgram(prog);
                    localStorage.setItem(m[2], JSON.stringify(prog));
                    prettyPrintProgram(prog);
                } catch (e) {
                    printLine(`Invalid file: ${m[2]}`);
                }
            }
        } else {
            // Modify the in-memory program and then display it.
            prettifyProgram(program);
            prettyPrintProgram(program);
        }
    } else if (command.toUpperCase() === 'LIST') {
        program.sort((a,b)=>a.number-b.number).forEach(line=>printLine(`${line.number} ${line.content}`));
    } else if (command.toUpperCase() === 'NEW') {
        program = [];
        printLine('Program cleared');
    } else if (command.toUpperCase() === 'RENUM') {
        renumProgram();
    } else if (command.toUpperCase() === 'FILES') {
        const keys = Object.keys(localStorage).filter(k => !k.startsWith('__') && k.toLowerCase().endsWith('.bas')).sort();
        if (keys.length === 0) {
            printLine('No files.');
        } else {
            const maxLen = Math.max(...keys.map(k => k.length));
            const colWidth = maxLen + 2;
            const numCols = Math.max(1, Math.floor(maxCols / colWidth));
            for (let i = 0; i < keys.length; i += numCols) {
                const row = keys.slice(i, i + numCols).map(k => k.padEnd(colWidth)).join('');
                printLine(row.replace(/\s+$/, ''));
            }
        }
    } else if (command.toUpperCase() === 'HELP') {
        printHelp();
    } else if (command.toUpperCase().startsWith('LINE')) {
        drawLine(command.substring(4).trim(), variables);
    } else if (command.toUpperCase().startsWith('CIRCLE')) {
        drawCircle(command.substring(6).trim(), variables);
    } else if (/^[A-Za-z]\w*\s*=/.test(command)) {
        const varMatch = command.match(/^([A-Za-z]\w*)\s*=\s*(.+)$/);
        if (varMatch) {
            const variable = varMatch[1];
            const expression = varMatch[2];
            try {
                const result = evaluateExpression(expression, variables);
                variables[variable] = result;
                printLine(`${variable} = ${result}`);
            } catch (e) {
                printLine(`Error: ${e.message}`);
            }
        }
    } else if (command.toUpperCase() === 'VARS') {
        const varEntries = Object.entries(variables);
        if (varEntries.length === 0) {
            printLine('No variables defined.');
        } else {
            varEntries.forEach(([name, value]) => printLine(`${name} = ${value}`));
        }
    } else if (command.toUpperCase() === 'UPPER') {
        program.forEach(line => line.content = line.content.toUpperCase());
        printLine('Program converted to uppercase');
    } else {
        printLine('Syntax error');
    }
    return false;
}

function handleKeyDown(e) {
    const tag = (e.target && e.target.tagName || '').toUpperCase();
    if (tag === 'BUTTON' || tag === 'INPUT' || tag === 'TEXTAREA') return;
    if (emacsMode) {
        handleEmacsKey(e);
        return;
    }
    // Ctrl+C breaks a running program (only when one is active; otherwise
    // the browser's native copy handler keeps working).
    if (e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'c' || e.key === 'C')) {
        if (runState) {
            e.preventDefault();
            interruptProgram();
            return;
        }
    }
    // Debug-mode key handling.
    if (debugMode && runState) {
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        // Sub-mode: typing N for "s" auto-step.
        if (debugInputMode) {
            if (e.key === 'Enter') {
                const n = parseInt(debugInputBuffer, 10);
                debugInputMode = false;
                debugInputBuffer = '';
                if (!isNaN(n) && n > 0) {
                    debugAutoSteps = n;
                    debugRunAutoStep();
                } else {
                    printScreen();
                }
                e.preventDefault();
                return;
            }
            if (e.key === 'Escape') {
                debugInputMode = false;
                debugInputBuffer = '';
                printScreen();
                e.preventDefault();
                return;
            }
            if (e.key === 'Backspace') {
                debugInputBuffer = debugInputBuffer.slice(0, -1);
                printScreen();
                e.preventDefault();
                return;
            }
            if (/^\d$/.test(e.key)) {
                debugInputBuffer += e.key;
                printScreen();
                e.preventDefault();
                return;
            }
            e.preventDefault();
            return;
        }
        const k = (e.key || '').toLowerCase();
        if (k === 'n' || e.key === ' ' || e.key === 'Enter') {
            e.preventDefault();
            debugStep();
            printScreen();
            return;
        }
        if (k === 's') {
            // Open the auto-step count prompt.
            e.preventDefault();
            debugInputMode = true;
            debugInputBuffer = '';
            printScreen();
            return;
        }
        if (e.key === 'ArrowUp' || k === 'i') {
            e.preventDefault();
            if (debugVarScroll > 0) debugVarScroll--;
            printScreen();
            return;
        }
        if (e.key === 'ArrowDown' || k === 'm') {
            e.preventDefault();
            debugVarScroll++;       // clamped inside renderDebugVariables
            printScreen();
            return;
        }
        if (e.key === 'PageUp') {
            e.preventDefault();
            debugVarScroll = Math.max(0, debugVarScroll - 5);
            printScreen();
            return;
        }
        if (e.key === 'PageDown') {
            e.preventDefault();
            debugVarScroll += 5;
            printScreen();
            return;
        }
        if (k === 'c') {
            e.preventDefault();
            debugMode = false;
            debugCleanupAuto();
            runStep();
            return;
        }
        if (k === 'q') {
            e.preventDefault();
            debugMode = false;
            debugCleanupAuto();
            interruptProgram();
            return;
        }
        e.preventDefault();
        return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;

    const key = e.key;

    if (key === 'ArrowLeft') {
        if (cursorCol > 0) cursorCol--;
        else if (cursorRow > 0) {
            cursorRow--;
            cursorCol = maxCols - 1;
        }
        e.preventDefault();
    } else if (key === 'ArrowRight') {
        if (cursorCol < maxCols - 1) cursorCol++;
        else if (cursorRow < getInputBoundary()) {
            cursorCol = 0;
            cursorRow++;
        }
        e.preventDefault();
    } else if (key === 'ArrowUp') {
        if (cursorRow > 0) cursorRow--;
        e.preventDefault();
    } else if (key === 'ArrowDown') {
        if (cursorRow < getInputBoundary()) cursorRow++;
        e.preventDefault();
    } else if (key === 'Home') {
        cursorCol = 0;
        e.preventDefault();
    } else if (key === 'End') {
        const trimmed = (buffer[cursorRow] || '').replace(/\s+$/, '');
        cursorCol = Math.min(trimmed.length, maxCols - 1);
        e.preventDefault();
    } else if (key === 'Backspace') {
        if (cursorCol > 0) {
            const line = (buffer[cursorRow] || '').padEnd(maxCols, ' ');
            buffer[cursorRow] = (line.substring(0, cursorCol - 1) + line.substring(cursorCol) + ' ').substring(0, maxCols);
            cursorCol--;
        }
        e.preventDefault();
    } else if (key === 'Delete') {
        const line = (buffer[cursorRow] || '').padEnd(maxCols, ' ');
        buffer[cursorRow] = (line.substring(0, cursorCol) + line.substring(cursorCol + 1) + ' ').substring(0, maxCols);
        e.preventDefault();
    } else if (key === 'Enter') {
        executeCurrentLine();
        e.preventDefault();
    } else if (key.length === 1) {
        const line = (buffer[cursorRow] || '').padEnd(maxCols, ' ');
        buffer[cursorRow] = (line.substring(0, cursorCol) + key + line.substring(cursorCol)).substring(0, maxCols);
        cursorCol++;
        if (cursorCol >= maxCols) cursorCol = maxCols - 1;
        e.preventDefault();
    } else {
        return;
    }

    printScreen();
}

document.addEventListener('keydown', handleKeyDown);
textScreen.addEventListener('click', () => screenEl.focus());
screenEl.addEventListener('click', () => screenEl.focus());

// ============================================================
// EMACS-style editor
// ============================================================

function startEmacs(filename) {
    // Abort any BASIC program that might still be paused on a WAIT.
    if (pendingTimer) {
        clearTimeout(pendingTimer);
        pendingTimer = null;
    }
    runState = null;
    emacsFilename = filename || null;
    if (filename) {
        const data = localStorage.getItem(filename);
        if (data) {
            try { program = JSON.parse(data); } catch (e) { program = []; }
        } else {
            program = [];
        }
    }
    program.sort((a, b) => a.number - b.number);
    emacsLines = program.map(l => `${l.number} ${l.content}`);
    if (emacsLines.length === 0) emacsLines = [''];
    emacsRow = 0;
    emacsCol = 0;
    emacsViewOffset = 0;
    emacsKill = '';
    emacsPrefix = null;
    emacsModified = false;
    emacsMark = null;
    emacsShowLineNumbers = false;
    emacsPromptState = null;
    emacsHelpVisible = false;
    emacsHelpScroll = 0;
    emacsHelpRow = 0;
    emacsActiveWindow = 'editor';
    emacsCompletions = null;
    emacsMode = true;
    emacsMessage = filename
        ? `Editing "${filename}".  C-x C-s save  C-x C-c exit  ESC x: M-x`
        : 'Editing program.  C-x C-s save  C-x C-c exit  ESC x: M-x';
    textScreen.style.background = '#000';
    renderEmacs();
    screenEl.focus();
}

function exitEmacs() {
    emacsMode = false;
    emacsLines = [''];
    emacsPrefix = null;
    textScreen.style.background = '';
    printOkPrompt();
    screenEl.focus();
}

function saveEmacs() {
    const newProgram = [];
    for (let i = 0; i < emacsLines.length; i++) {
        const line = emacsLines[i].trim();
        if (line === '') continue;
        const m = line.match(/^(\d+)(?:\s+(.*))?$/);
        if (!m) {
            emacsMessage = `Save error at line ${i + 1}: must start with line number`;
            return;
        }
        const lineNumber = parseInt(m[1], 10);
        const content = (m[2] || '').trim();
        if (content !== '') {
            newProgram.push({ number: lineNumber, content });
        }
    }
    program = newProgram;
    if (emacsFilename) {
        localStorage.setItem(emacsFilename, JSON.stringify(newProgram));
        emacsMessage = `Wrote "${emacsFilename}" (${newProgram.length} lines)`;
    } else {
        emacsMessage = `Saved to memory (${newProgram.length} lines)`;
    }
    emacsModified = false;
}

function emacsModeBar(text) {
    const padded = String(text).padEnd(maxCols, ' ').substring(0, maxCols);
    return '<span style="background:#444;color:#fff">' + escapeHtml(padded) + '</span>';
}

function emacsRenderEditor(lines, rowCount) {
    if (emacsRow < emacsViewOffset) emacsViewOffset = emacsRow;
    if (emacsRow >= emacsViewOffset + rowCount) emacsViewOffset = emacsRow - rowCount + 1;
    if (emacsViewOffset < 0) emacsViewOffset = 0;

    const lnPrefixLen = emacsShowLineNumbers ? 5 : 0;
    const contentCols = maxCols - lnPrefixLen;
    const showCursor = emacsActiveWindow === 'editor' && !emacsPromptState;

    for (let i = 0; i < rowCount; i++) {
        const idx = emacsViewOffset + i;
        const present = idx < emacsLines.length;
        const raw = present ? emacsLines[idx] : '~';
        const lnPrefix = emacsShowLineNumbers
            ? (present ? String(idx + 1).padStart(4, ' ') + ' ' : '     ')
            : '';
        const padded = (raw || '').padEnd(contentCols, ' ').substring(0, contentCols);
        if (idx === emacsRow && showCursor) {
            const col = Math.max(0, Math.min(emacsCol, contentCols - 1));
            const before = padded.substring(0, col);
            const charAt = padded.substring(col, col + 1) || ' ';
            const after = padded.substring(col + 1);
            lines.push(escapeHtml(lnPrefix) + escapeHtml(before) + '<span id="cursor">' + escapeHtml(charAt) + '</span>' + escapeHtml(after));
        } else {
            lines.push(escapeHtml(lnPrefix + padded));
        }
    }
}

function emacsRenderHelp(lines, rowCount) {
    // adjust scroll so the help cursor stays visible
    if (emacsHelpRow < emacsHelpScroll) emacsHelpScroll = emacsHelpRow;
    if (emacsHelpRow >= emacsHelpScroll + rowCount) emacsHelpScroll = emacsHelpRow - rowCount + 1;
    if (emacsHelpScroll < 0) emacsHelpScroll = 0;

    const showCursor = emacsActiveWindow === 'help' && !emacsPromptState;

    for (let i = 0; i < rowCount; i++) {
        const idx = emacsHelpScroll + i;
        const text = idx < emacsHelpText.length ? emacsHelpText[idx] : '';
        const padded = text.padEnd(maxCols, ' ').substring(0, maxCols);
        if (idx === emacsHelpRow && showCursor) {
            const charAt = padded.substring(0, 1) || ' ';
            const rest = padded.substring(1);
            lines.push('<span id="cursor">' + escapeHtml(charAt) + '</span>' + escapeHtml(rest));
        } else {
            lines.push(escapeHtml(padded));
        }
    }
}

function emacsEditorModeText() {
    const dirty = emacsModified ? '**' : '--';
    const fname = emacsFilename || '*program*';
    const markStr = emacsMark ? ` Mark@L${emacsMark.row + 1}C${emacsMark.col + 1}` : '';
    return `${dirty} ${fname}  L${emacsRow + 1}/${emacsLines.length} C${emacsCol + 1}${markStr}`;
}

function emacsRenderPromptBar() {
    const text = emacsPromptState.prompt + emacsPromptState.buffer;
    const padded = text.padEnd(maxCols, ' ').substring(0, maxCols);
    const cursorAt = Math.min(text.length, maxCols - 1);
    const before = padded.substring(0, cursorAt);
    const charAt = padded.substring(cursorAt, cursorAt + 1) || ' ';
    const after = padded.substring(cursorAt + 1);
    return '<span style="background:#444;color:#fff">' + escapeHtml(before) + '</span><span id="cursor">' + escapeHtml(charAt) + '</span><span style="background:#444;color:#fff">' + escapeHtml(after) + '</span>';
}

function emacsRenderEchoArea() {
    if (emacsPromptState) {
        const text = emacsPromptState.prompt + emacsPromptState.buffer;
        const padded = text.padEnd(maxCols, ' ').substring(0, maxCols);
        const cursorAt = Math.min(text.length, maxCols - 1);
        const before = padded.substring(0, cursorAt);
        const charAt = padded.substring(cursorAt, cursorAt + 1) || ' ';
        const after = padded.substring(cursorAt + 1);
        return escapeHtml(before) + '<span id="cursor">' + escapeHtml(charAt) + '</span>' + escapeHtml(after);
    }
    const text = emacsMessage || '';
    return escapeHtml(text.padEnd(maxCols, ' ').substring(0, maxCols));
}

function renderEmacs() {
    const lines = [];

    if (emacsCompletions) {
        // M-x completion candidates take over the bottom split.
        emacsRenderEditor(lines, 11);
        lines.push(emacsModeBar('-- ' + emacsEditorModeText().substring(3)));
        const cap = 11;
        for (let i = 0; i < cap; i++) {
            const text = i < emacsCompletions.length ? emacsCompletions[i] : '';
            lines.push(escapeHtml(text.padEnd(maxCols, ' ').substring(0, maxCols)));
        }
        const more = emacsCompletions.length > cap
            ? ' (' + (emacsCompletions.length - cap) + ' more)'
            : '';
        lines.push(emacsModeBar('-- *Completions*  ' + emacsCompletions.length + ' candidate(s)' + more));
        lines.push(emacsRenderEchoArea());
    } else if (emacsHelpVisible) {
        // Split: 11 (editor) + 1 (mode) + 11 (help) + 1 (mode) + 1 (echo) = 25
        const editorActive = emacsActiveWindow === 'editor';
        const helpActive = emacsActiveWindow === 'help';
        emacsRenderEditor(lines, 11);
        lines.push(emacsModeBar((editorActive ? '>>' : '--') + ' ' + emacsEditorModeText().substring(3)));
        emacsRenderHelp(lines, 11);
        lines.push(emacsModeBar((helpActive ? '>>' : '--') + ' *Help*  C-x o switch  C-x 1 close'));
        lines.push(emacsRenderEchoArea());
    } else {
        // Single window: 24 + 1 = 25
        emacsRenderEditor(lines, 24);
        if (emacsPromptState) {
            lines.push(emacsRenderPromptBar());
        } else {
            lines.push(emacsModeBar(emacsEditorModeText() + '   ' + emacsMessage));
        }
    }

    textScreen.innerHTML = lines.join('\n');
}

function emacsForwardChar() {
    const line = emacsLines[emacsRow] || '';
    if (emacsCol < line.length) emacsCol++;
    else if (emacsRow < emacsLines.length - 1) {
        emacsRow++;
        emacsCol = 0;
    }
}

function emacsBackwardChar() {
    if (emacsCol > 0) emacsCol--;
    else if (emacsRow > 0) {
        emacsRow--;
        emacsCol = (emacsLines[emacsRow] || '').length;
    }
}

function emacsNextLine() {
    if (emacsRow < emacsLines.length - 1) {
        emacsRow++;
        emacsCol = Math.min(emacsCol, (emacsLines[emacsRow] || '').length);
    }
}

function emacsPreviousLine() {
    if (emacsRow > 0) {
        emacsRow--;
        emacsCol = Math.min(emacsCol, (emacsLines[emacsRow] || '').length);
    }
}

function emacsBeginningOfLine() { emacsCol = 0; }
function emacsEndOfLine() { emacsCol = (emacsLines[emacsRow] || '').length; }

// Help-window navigation
function emacsHelpNextLine() {
    if (emacsHelpRow < emacsHelpText.length - 1) emacsHelpRow++;
}
function emacsHelpPreviousLine() {
    if (emacsHelpRow > 0) emacsHelpRow--;
}
function emacsHelpBeginningOfBuffer() { emacsHelpRow = 0; }
function emacsHelpEndOfBuffer() { emacsHelpRow = emacsHelpText.length - 1; }
function emacsReadOnlyMsg() { emacsMessage = 'Buffer is read-only'; }

function emacsBeginningOfBuffer() { emacsRow = 0; emacsCol = 0; }
function emacsEndOfBuffer() {
    emacsRow = emacsLines.length - 1;
    emacsCol = (emacsLines[emacsRow] || '').length;
}

function emacsDeleteChar() {
    const line = emacsLines[emacsRow] || '';
    if (emacsCol < line.length) {
        emacsLines[emacsRow] = line.substring(0, emacsCol) + line.substring(emacsCol + 1);
        emacsModified = true;
    } else if (emacsRow < emacsLines.length - 1) {
        emacsLines[emacsRow] = line + (emacsLines[emacsRow + 1] || '');
        emacsLines.splice(emacsRow + 1, 1);
        emacsModified = true;
    }
}

function emacsBackwardDeleteChar() {
    if (emacsCol > 0) {
        const line = emacsLines[emacsRow] || '';
        emacsLines[emacsRow] = line.substring(0, emacsCol - 1) + line.substring(emacsCol);
        emacsCol--;
        emacsModified = true;
    } else if (emacsRow > 0) {
        const prev = emacsLines[emacsRow - 1] || '';
        const cur = emacsLines[emacsRow] || '';
        emacsLines[emacsRow - 1] = prev + cur;
        emacsLines.splice(emacsRow, 1);
        emacsRow--;
        emacsCol = prev.length;
        emacsModified = true;
    }
}

function emacsKillLine() {
    const line = emacsLines[emacsRow] || '';
    if (emacsCol < line.length) {
        emacsKill = line.substring(emacsCol);
        emacsLines[emacsRow] = line.substring(0, emacsCol);
    } else if (emacsRow < emacsLines.length - 1) {
        emacsKill = '\n';
        emacsLines[emacsRow] = line + (emacsLines[emacsRow + 1] || '');
        emacsLines.splice(emacsRow + 1, 1);
    } else {
        return;
    }
    emacsModified = true;
}

function emacsYank() {
    if (!emacsKill) return;
    if (emacsKill === '\n') {
        const line = emacsLines[emacsRow] || '';
        emacsLines.splice(emacsRow + 1, 0, line.substring(emacsCol));
        emacsLines[emacsRow] = line.substring(0, emacsCol);
        emacsRow++;
        emacsCol = 0;
    } else {
        const line = emacsLines[emacsRow] || '';
        emacsLines[emacsRow] = line.substring(0, emacsCol) + emacsKill + line.substring(emacsCol);
        emacsCol += emacsKill.length;
    }
    emacsModified = true;
}

function emacsNewline() {
    const line = emacsLines[emacsRow] || '';
    emacsLines.splice(emacsRow + 1, 0, line.substring(emacsCol));
    emacsLines[emacsRow] = line.substring(0, emacsCol);
    emacsRow++;
    emacsCol = 0;
    emacsModified = true;
}

function emacsInsertChar(c) {
    const line = emacsLines[emacsRow] || '';
    emacsLines[emacsRow] = line.substring(0, emacsCol) + c + line.substring(emacsCol);
    emacsCol++;
    emacsModified = true;
}

const emacsMxCommands = [
    'set-mark-command',
    'goto-line',
    'set-line-number',
    'help'
];

function handleEmacsPromptKey(e) {
    const key = e.key;

    if (key === 'Enter') {
        const buf = emacsPromptState.buffer;
        const cb = emacsPromptState.callback;
        emacsPromptState = null;
        emacsCompletions = null;
        cb(buf);
        e.preventDefault();
        renderEmacs();
        return;
    }
    if (key === 'Escape' || (e.ctrlKey && key.toLowerCase() === 'g')) {
        emacsPromptState = null;
        emacsCompletions = null;
        emacsMessage = 'Quit';
        e.preventDefault();
        renderEmacs();
        return;
    }
    if (key === 'Backspace') {
        emacsPromptState.buffer = emacsPromptState.buffer.slice(0, -1);
        emacsCompletions = null;
        e.preventDefault();
        renderEmacs();
        return;
    }
    // Space in the M-x prompt triggers command-name completion.
    if (key === ' ' && emacsPromptState.prompt === 'M-x ') {
        const prefix = emacsPromptState.buffer;
        const matches = emacsMxCommands.filter(c => c.startsWith(prefix));
        if (matches.length === 1) {
            emacsPromptState.buffer = matches[0];
            emacsCompletions = null;
        } else if (matches.length > 1) {
            let common = matches[0];
            for (const m of matches.slice(1)) {
                while (!m.startsWith(common)) common = common.slice(0, -1);
            }
            if (common.length > prefix.length) {
                emacsPromptState.buffer = common;
            }
            // Show candidates in the bottom split window.
            emacsCompletions = matches.slice();
        } else {
            // No match — just insert a literal space.
            emacsPromptState.buffer += ' ';
            emacsCompletions = null;
        }
        e.preventDefault();
        renderEmacs();
        return;
    }
    if (!e.ctrlKey && !e.metaKey && !e.altKey && key.length === 1) {
        emacsPromptState.buffer += key;
        // Re-narrow the candidate list as the user keeps typing.
        if (emacsCompletions && emacsPromptState.prompt === 'M-x ') {
            const ms = emacsMxCommands.filter(c => c.startsWith(emacsPromptState.buffer));
            emacsCompletions = ms.length > 1 ? ms : null;
        }
        e.preventDefault();
        renderEmacs();
        return;
    }
    e.preventDefault();
}

function startMxPrompt() {
    emacsPromptState = {
        prompt: 'M-x ',
        buffer: '',
        callback: (input) => executeMxCommand(input.trim())
    };
    emacsMessage = '';
    renderEmacs();
}

function executeMxCommand(name) {
    if (name === '') {
        emacsMessage = 'No command';
    } else if (name === 'set-mark-command') {
        emacsMark = { row: 0, col: 0 };
        emacsMessage = 'Mark set at beginning of buffer';
    } else if (name === 'goto-line') {
        emacsPromptState = {
            prompt: 'Goto line: ',
            buffer: '',
            callback: (input) => {
                const n = parseInt(input.trim(), 10);
                if (isNaN(n) || n < 1) {
                    emacsMessage = `Invalid line: ${input}`;
                } else {
                    const target = Math.min(n - 1, emacsLines.length - 1);
                    emacsRow = Math.max(0, target);
                    emacsCol = Math.min(emacsCol, (emacsLines[emacsRow] || '').length);
                    emacsMessage = `Went to line ${emacsRow + 1}`;
                }
            }
        };
    } else if (name === 'set-line-number') {
        emacsShowLineNumbers = !emacsShowLineNumbers;
        emacsMessage = emacsShowLineNumbers ? 'Line numbers on' : 'Line numbers off';
    } else if (name === 'help') {
        emacsHelpVisible = !emacsHelpVisible;
        emacsHelpScroll = 0;
        emacsHelpRow = 0;
        if (!emacsHelpVisible) emacsActiveWindow = 'editor';
        emacsMessage = emacsHelpVisible
            ? 'Help opened (C-x o switch, C-x 1 close)'
            : 'Help closed';
    } else {
        emacsMessage = `[No command: ${name}]`;
    }
}

function handleEmacsKey(e) {
    if (e.metaKey) return;  // skip Mac Cmd

    const key = e.key;

    // 1) prompt input mode (M-x, Goto line, etc.)
    if (emacsPromptState) {
        handleEmacsPromptKey(e);
        return;
    }

    // 2) Alt+x = M-x (graphical-emacs style)
    if (e.altKey && !e.ctrlKey) {
        if (key.toLowerCase() === 'x') {
            e.preventDefault();
            startMxPrompt();
            return;
        }
        e.preventDefault();
        return;
    }

    // 3) Escape: enter ESC-prefix mode (terminal-emacs style)
    if (key === 'Escape') {
        if (emacsPrefix === 'ESC') {
            emacsPrefix = null;
            emacsMessage = 'Quit';
        } else {
            emacsPrefix = 'ESC';
            emacsMessage = 'ESC-';
        }
        e.preventDefault();
        renderEmacs();
        return;
    }

    // 4) ESC prefix consumed by next key
    if (emacsPrefix === 'ESC') {
        emacsPrefix = null;
        if (key.toLowerCase() === 'x' && !e.ctrlKey) {
            e.preventDefault();
            startMxPrompt();
            return;
        }
        emacsMessage = `ESC ${key} is undefined`;
        e.preventDefault();
        renderEmacs();
        return;
    }

    // 5) C-x prefix
    if (emacsPrefix === 'C-x') {
        emacsPrefix = null;
        if (e.ctrlKey) {
            const k = key.toLowerCase();
            if (k === 's') {
                saveEmacs();
            } else if (k === 'c') {
                e.preventDefault();
                exitEmacs();
                return;
            } else {
                emacsMessage = `C-x C-${k} is undefined`;
            }
        } else if (key === '1') {
            if (emacsHelpVisible) {
                emacsHelpVisible = false;
                emacsActiveWindow = 'editor';
                emacsMessage = 'Help closed';
            } else {
                emacsMessage = 'Already a single window';
            }
        } else if (key === 'o' || key === 'O') {
            if (emacsHelpVisible) {
                emacsActiveWindow = (emacsActiveWindow === 'editor') ? 'help' : 'editor';
                emacsMessage = `Now in ${emacsActiveWindow} window`;
            } else {
                emacsMessage = 'No other window';
            }
        } else {
            emacsMessage = `C-x ${key} is undefined`;
        }
        e.preventDefault();
        renderEmacs();
        return;
    }

    // 6) Plain Ctrl combos (movement / editing)
    if (e.ctrlKey) {
        const k = key.toLowerCase();
        // Try to grab the event before the browser acts on it.
        // (Note: some browsers reserve combos like Ctrl+N for "new window"
        //  and may ignore preventDefault. Use arrow keys as fallback.)
        if ('xfbmpaedhkyg'.indexOf(k) !== -1) {
            e.preventDefault();
            e.stopPropagation();
        }
        let handled = true;
        const inHelp = emacsActiveWindow === 'help';
        switch (k) {
            case 'x': emacsPrefix = 'C-x'; emacsMessage = 'C-x-'; break;
            case 'f': if (!inHelp) emacsForwardChar(); break;
            case 'b': if (!inHelp) emacsBackwardChar(); break;
            case 'm': inHelp ? emacsHelpNextLine() : emacsNextLine(); break;
            case 'p': inHelp ? emacsHelpPreviousLine() : emacsPreviousLine(); break;
            case 'a': inHelp ? emacsHelpBeginningOfBuffer() : emacsBeginningOfLine(); break;
            case 'e': inHelp ? emacsHelpEndOfBuffer() : emacsEndOfLine(); break;
            case 'd': inHelp ? emacsReadOnlyMsg() : emacsDeleteChar(); break;
            case 'h': inHelp ? emacsReadOnlyMsg() : emacsBackwardDeleteChar(); break;
            case 'k': inHelp ? emacsReadOnlyMsg() : emacsKillLine(); break;
            case 'y': inHelp ? emacsReadOnlyMsg() : emacsYank(); break;
            case 'g': emacsPrefix = null; emacsMessage = 'Quit'; break;
            default: handled = false;
        }
        if (handled) {
            e.preventDefault();
            renderEmacs();
        }
        return;
    }

    // 7) Plain (non-modifier) keys
    let handled = true;
    const inHelp = emacsActiveWindow === 'help';
    if (key === 'ArrowLeft') { if (!inHelp) emacsBackwardChar(); }
    else if (key === 'ArrowRight') { if (!inHelp) emacsForwardChar(); }
    else if (key === 'ArrowUp') inHelp ? emacsHelpPreviousLine() : emacsPreviousLine();
    else if (key === 'ArrowDown') inHelp ? emacsHelpNextLine() : emacsNextLine();
    else if (key === 'Home') inHelp ? emacsHelpBeginningOfBuffer() : emacsBeginningOfLine();
    else if (key === 'End') inHelp ? emacsHelpEndOfBuffer() : emacsEndOfLine();
    else if (key === 'PageUp') {
        for (let i = 0; i < 10; i++) (inHelp ? emacsHelpPreviousLine : emacsPreviousLine)();
    }
    else if (key === 'PageDown') {
        for (let i = 0; i < 10; i++) (inHelp ? emacsHelpNextLine : emacsNextLine)();
    }
    else if (key === 'Backspace') inHelp ? emacsReadOnlyMsg() : emacsBackwardDeleteChar();
    else if (key === 'Delete') inHelp ? emacsReadOnlyMsg() : emacsDeleteChar();
    else if (key === 'Enter') inHelp ? emacsReadOnlyMsg() : emacsNewline();
    else if (key.length === 1) inHelp ? emacsReadOnlyMsg() : emacsInsertChar(key);
    else handled = false;

    if (handled) {
        e.preventDefault();
        renderEmacs();
    }
}

// Seed sample programs only if not already present (do not wipe user's saves on every load).
if (!localStorage.getItem('test00.bas')) {
    const initialProgram = [
        { number: 10, content: 'FOR I=1 TO 3' },
        { number: 20, content: 'PRINT "aaa"' },
        { number: 23, content: 'LINE(10+I*60,100)-(100,I*40+200),GREEN' },
        { number: 25, content: 'PRINT I'},
        { number: 30, content: 'NEXT'},
        { number: 40, content: 'LINE (10,10)-(100,200),BLUE'},
        { number: 50, content: 'CIRCLE (100,100),70,RED'}
    ];
    localStorage.setItem('test00.bas', JSON.stringify(initialProgram));
}
if (!localStorage.getItem('test01.bas')) {
    const initialProgram = [
        { number: 10, content: 'FOR I=1 TO 3' },
        { number: 20, content: 'PRINT "aaa"' },
        { number: 23, content: 'LINE(10+I*60,100)-(100,I*40+200),GREEN' },
        { number: 25, content: 'PRINT I'},
        { number: 30, content: 'NEXT'},
        { number: 40, content: 'LINE (10,10)-(100,200),BLUE'},
        { number: 50, content: 'CIRCLE (100,100),70,RED'}
    ];
    localStorage.setItem('test01.bas', JSON.stringify(initialProgram));
}

const sampleFiles = {
    'hello.bas': [
        { number: 10, content: 'PRINT "HELLO, WORLD!"' },
        { number: 20, content: 'PRINT "WELCOME TO BASIC."' }
    ],
    'forloop.bas': [
        { number: 10, content: 'FOR I=1 TO 10' },
        { number: 20, content: 'PRINT I' },
        { number: 30, content: 'NEXT' }
    ],
    'mtable.bas': [
        { number: 10, content: 'FOR I=1 TO 9' },
        { number: 20, content: 'K=7*I' },
        { number: 30, content: 'PRINT K' },
        { number: 40, content: 'NEXT' }
    ],
    'add.bas': [
        { number: 10, content: 'A=10' },
        { number: 20, content: 'B=20' },
        { number: 30, content: 'C=A+B' },
        { number: 40, content: 'PRINT C' }
    ],
    'sum100.bas': [
        { number: 10, content: 'S=0' },
        { number: 20, content: 'FOR I=1 TO 100' },
        { number: 30, content: 'S=S+I' },
        { number: 40, content: 'NEXT' },
        { number: 50, content: 'PRINT S' }
    ],
    'line.bas': [
        { number: 10, content: 'CLS 2' },
        { number: 20, content: 'LINE (10,10)-(630,400),WHITE' },
        { number: 30, content: 'LINE (630,10)-(10,400),WHITE' },
        { number: 40, content: 'LINE (10,205)-(630,205),YELLOW' },
        { number: 50, content: 'LINE (320,10)-(320,400),YELLOW' }
    ],
    'circle.bas': [
        { number: 10, content: 'CLS 2' },
        { number: 20, content: 'CIRCLE (320,200),120,RED' },
        { number: 30, content: 'CIRCLE (320,200),90,YELLOW' },
        { number: 40, content: 'CIRCLE (320,200),60,GREEN' },
        { number: 50, content: 'CIRCLE (320,200),30,CYAN' }
    ],
    'star.bas': [
        { number: 10, content: 'CLS 2' },
        { number: 20, content: 'FOR I=1 TO 32' },
        { number: 30, content: 'X=I*20' },
        { number: 40, content: 'LINE (320,200)-(X,10),CYAN' },
        { number: 50, content: 'LINE (320,200)-(X,400),MAGENTA' },
        { number: 60, content: 'NEXT' }
    ],
    'boxes.bas': [
        { number: 10, content: 'CLS 2' },
        { number: 20, content: 'FOR I=1 TO 10' },
        { number: 30, content: 'X=I*20' },
        { number: 40, content: 'Y=I*15' },
        { number: 50, content: 'LINE (X,Y)-(640-X,Y),GREEN' },
        { number: 60, content: 'LINE (X,Y)-(X,400-Y),GREEN' },
        { number: 70, content: 'LINE (640-X,Y)-(640-X,400-Y),GREEN' },
        { number: 80, content: 'LINE (X,400-Y)-(640-X,400-Y),GREEN' },
        { number: 90, content: 'NEXT' }
    ],
    'spiral.bas': [
        { number: 10, content: 'CLS 2' },
        { number: 20, content: 'FOR I=1 TO 12' },
        { number: 30, content: 'X=160+I*20' },
        { number: 40, content: 'R=I*8' },
        { number: 50, content: 'CIRCLE (X,200),R,WHITE' },
        { number: 60, content: 'NEXT' }
    ],
    'grid.bas': [
        { number: 10, content: 'CLS 2' },
        { number: 20, content: 'FOR I=0 TO 10' },
        { number: 30, content: 'X=I*60' },
        { number: 40, content: 'LINE (X,10)-(X,400),WHITE' },
        { number: 50, content: 'NEXT' },
        { number: 60, content: 'FOR I=0 TO 8' },
        { number: 70, content: 'Y=10+I*48' },
        { number: 80, content: 'LINE (10,Y)-(610,Y),WHITE' },
        { number: 90, content: 'NEXT' }
    ],
    'flag.bas': [
        { number: 10, content: 'CLS 2' },
        { number: 20, content: 'LINE (200,100)-(440,100),WHITE' },
        { number: 30, content: 'LINE (440,100)-(440,300),WHITE' },
        { number: 40, content: 'LINE (440,300)-(200,300),WHITE' },
        { number: 50, content: 'LINE (200,300)-(200,100),WHITE' },
        { number: 60, content: 'CIRCLE (320,200),50,RED' }
    ],
    'rainbow.bas': [
        { number: 10, content: 'CLS 2' },
        { number: 20, content: 'CIRCLE (320,400),200,RED' },
        { number: 30, content: 'CIRCLE (320,400),180,ORANGE' },
        { number: 40, content: 'CIRCLE (320,400),160,YELLOW' },
        { number: 50, content: 'CIRCLE (320,400),140,GREEN' },
        { number: 60, content: 'CIRCLE (320,400),120,BLUE' },
        { number: 70, content: 'CIRCLE (320,400),100,VIOLET' }
    ],
    'xmas.bas': [
        { number: 10, content: 'CLS 2' },
        { number: 20, content: 'LINE (320,40)-(220,180),GREEN' },
        { number: 30, content: 'LINE (320,40)-(420,180),GREEN' },
        { number: 40, content: 'LINE (220,180)-(420,180),GREEN' },
        { number: 50, content: 'LINE (270,180)-(170,290),GREEN' },
        { number: 60, content: 'LINE (370,180)-(470,290),GREEN' },
        { number: 70, content: 'LINE (170,290)-(470,290),GREEN' },
        { number: 80, content: 'LINE (300,290)-(300,360),BROWN' },
        { number: 90, content: 'LINE (340,290)-(340,360),BROWN' },
        { number: 100, content: 'LINE (300,360)-(340,360),BROWN' },
        { number: 110, content: 'CIRCLE (320,30),10,YELLOW' }
    ],
    'clock.bas': [
        { number: 10, content: 'CLS 2' },
        { number: 20, content: 'CIRCLE (320,200),150,WHITE' },
        { number: 30, content: 'LINE (320,200)-(320,80),RED' },
        { number: 40, content: 'LINE (320,200)-(420,250),BLUE' },
        { number: 50, content: 'CIRCLE (320,80),5,WHITE' },
        { number: 60, content: 'CIRCLE (320,320),5,WHITE' },
        { number: 70, content: 'CIRCLE (170,200),5,WHITE' },
        { number: 80, content: 'CIRCLE (470,200),5,WHITE' }
    ],
    'house.bas': [
        { number: 10, content: 'CLS 2' },
        { number: 20, content: 'LINE (200,200)-(400,200),BROWN' },
        { number: 30, content: 'LINE (400,200)-(400,400),BROWN' },
        { number: 40, content: 'LINE (200,200)-(200,400),BROWN' },
        { number: 50, content: 'LINE (200,400)-(400,400),BROWN' },
        { number: 60, content: 'LINE (200,200)-(300,100),RED' },
        { number: 70, content: 'LINE (300,100)-(400,200),RED' },
        { number: 80, content: 'LINE (270,300)-(330,300),CYAN' },
        { number: 90, content: 'LINE (270,300)-(270,400),CYAN' },
        { number: 100, content: 'LINE (330,300)-(330,400),CYAN' },
        { number: 110, content: 'CIRCLE (320,360),20,YELLOW' }
    ],
    'fibon.bas': [
        { number: 10, content: 'A=0' },
        { number: 20, content: 'B=1' },
        { number: 30, content: 'FOR I=1 TO 12' },
        { number: 40, content: 'PRINT A' },
        { number: 50, content: 'C=A+B' },
        { number: 60, content: 'A=B' },
        { number: 70, content: 'B=C' },
        { number: 80, content: 'NEXT' }
    ],
    'squares.bas': [
        { number: 10, content: 'FOR I=1 TO 10' },
        { number: 20, content: 'K=I*I' },
        { number: 30, content: 'PRINT K' },
        { number: 40, content: 'NEXT' }
    ],
    'moire.bas': [
        { number: 10, content: 'CLS 2' },
        { number: 20, content: 'FOR I=1 TO 30' },
        { number: 30, content: 'X=I*20' },
        { number: 40, content: 'LINE (X,10)-(640-X,400),CYAN' },
        { number: 50, content: 'LINE (10,X*13)-(640,400-X*13),MAGENTA' },
        { number: 60, content: 'NEXT' }
    ],
    'maze.bas': [
        { number: 10, content: 'CLS 3' },
        { number: 20, content: 'W = 12' },
        { number: 30, content: 'H = 10' },
        { number: 40, content: 'CS = 30' },
        { number: 50, content: 'OX = 140' },
        { number: 60, content: 'OY = 70' },
        { number: 70, content: 'NC = W * H' },
        { number: 80, content: 'PRINT "GENERATING MAZE..."' },
        { number: 90, content: 'DIM WN(120)' },
        { number: 95, content: 'DIM WL(120)' },
        { number: 100, content: 'DIM VS(120)' },
        { number: 105, content: 'DIM SX(150)' },
        { number: 110, content: 'DIM SY(150)' },
        { number: 115, content: 'DIM NDR(4)' },
        { number: 120, content: 'FOR I = 0 TO NC - 1' },
        { number: 130, content: 'WN(I) = 1' },
        { number: 140, content: 'WL(I) = 1' },
        { number: 150, content: 'VS(I) = 0' },
        { number: 160, content: 'NEXT' },
        { number: 170, content: 'X = 0' },
        { number: 180, content: 'Y = 0' },
        { number: 190, content: 'SP = 0' },
        { number: 200, content: 'GOSUB *GENERATE' },
        { number: 210, content: 'CLS 3' },
        { number: 220, content: 'GOSUB *DRAWMAZE' },
        { number: 230, content: 'PRINT "MAZE GENERATED. SOLVING..."' },
        { number: 240, content: 'FOR I = 0 TO NC - 1' },
        { number: 250, content: 'VS(I) = 0' },
        { number: 260, content: 'NEXT' },
        { number: 270, content: 'SX(0) = 0' },
        { number: 280, content: 'SY(0) = 0' },
        { number: 290, content: 'SP = 1' },
        { number: 300, content: 'X = 0' },
        { number: 310, content: 'Y = 0' },
        { number: 320, content: 'TRIAL = 0' },
        { number: 330, content: 'FOUND = 0' },
        { number: 340, content: 'GIDX = (H - 1) * W + (W - 1)' },
        { number: 350, content: 'GOSUB *SOLVE' },
        { number: 360, content: 'IF FOUND = 0 THEN GOTO 1700' },
        { number: 370, content: 'PRINT "SOLVED!"' },
        { number: 380, content: 'PRINT "TRIALS: TRIAL"' },
        { number: 390, content: 'FOR PI = 0 TO SP - 2' },
        { number: 400, content: 'PX = OX + SX(PI) * CS + CS / 2' },
        { number: 410, content: 'PY = OY + SY(PI) * CS + CS / 2' },
        { number: 420, content: 'PX2 = OX + SX(PI + 1) * CS + CS / 2' },
        { number: 430, content: 'PY2 = OY + SY(PI + 1) * CS + CS / 2' },
        { number: 440, content: 'LINE (PX,PY)-(PX2,PY2),YELLOW' },
        { number: 450, content: 'NEXT' },
        { number: 460, content: 'LINE (OX-12,OY+CS/2)-(OX+CS/2,OY+CS/2),YELLOW' },
        { number: 470, content: 'PX = OX + (W-1) * CS + CS / 2' },
        { number: 480, content: 'PY = OY + (H-1) * CS + CS / 2' },
        { number: 490, content: 'LINE (PX,PY)-(OX+W*CS+12,PY),YELLOW' },
        { number: 500, content: 'END' },
        { number: 1700, content: 'PRINT "NO SOLUTION"' },
        { number: 1710, content: 'END' },
        { number: 2000, content: '*GENERATE' },
        { number: 2010, content: 'VS(Y * W + X) = 1' },
        { number: 2020, content: 'NB = 0' },
        { number: 2030, content: 'IF Y = 0 THEN GOTO 2070' },
        { number: 2040, content: 'IDX = (Y - 1) * W + X' },
        { number: 2050, content: 'IF VS(IDX) = 1 THEN GOTO 2070' },
        { number: 2060, content: 'NDR(NB) = 0' },
        { number: 2065, content: 'NB = NB + 1' },
        { number: 2070, content: 'IF X = W - 1 THEN GOTO 2110' },
        { number: 2080, content: 'IDX = Y * W + X + 1' },
        { number: 2090, content: 'IF VS(IDX) = 1 THEN GOTO 2110' },
        { number: 2100, content: 'NDR(NB) = 1' },
        { number: 2105, content: 'NB = NB + 1' },
        { number: 2110, content: 'IF Y = H - 1 THEN GOTO 2150' },
        { number: 2120, content: 'IDX = (Y + 1) * W + X' },
        { number: 2130, content: 'IF VS(IDX) = 1 THEN GOTO 2150' },
        { number: 2140, content: 'NDR(NB) = 2' },
        { number: 2145, content: 'NB = NB + 1' },
        { number: 2150, content: 'IF X = 0 THEN GOTO 2190' },
        { number: 2160, content: 'IDX = Y * W + X - 1' },
        { number: 2170, content: 'IF VS(IDX) = 1 THEN GOTO 2190' },
        { number: 2180, content: 'NDR(NB) = 3' },
        { number: 2185, content: 'NB = NB + 1' },
        { number: 2190, content: 'IF NB = 0 THEN RETURN' },
        { number: 2200, content: 'R = INT(RND(NB))' },
        { number: 2210, content: 'D = NDR(R)' },
        { number: 2220, content: 'NX = X' },
        { number: 2230, content: 'NY = Y' },
        { number: 2240, content: 'IF D = 0 THEN NY = Y - 1' },
        { number: 2245, content: 'IF D = 0 THEN WN(Y * W + X) = 0' },
        { number: 2250, content: 'IF D = 1 THEN NX = X + 1' },
        { number: 2255, content: 'IF D = 1 THEN WL(Y * W + X + 1) = 0' },
        { number: 2260, content: 'IF D = 2 THEN NY = Y + 1' },
        { number: 2265, content: 'IF D = 2 THEN WN((Y + 1) * W + X) = 0' },
        { number: 2270, content: 'IF D = 3 THEN NX = X - 1' },
        { number: 2275, content: 'IF D = 3 THEN WL(Y * W + X) = 0' },
        { number: 2280, content: 'SX(SP) = X' },
        { number: 2290, content: 'SY(SP) = Y' },
        { number: 2300, content: 'SP = SP + 1' },
        { number: 2310, content: 'X = NX' },
        { number: 2320, content: 'Y = NY' },
        { number: 2330, content: 'GOSUB *GENERATE' },
        { number: 2340, content: 'SP = SP - 1' },
        { number: 2350, content: 'X = SX(SP)' },
        { number: 2360, content: 'Y = SY(SP)' },
        { number: 2370, content: 'GOTO 2020' },
        { number: 3000, content: '*SOLVE' },
        { number: 3010, content: 'TRIAL = TRIAL + 1' },
        { number: 3020, content: 'VS(Y * W + X) = 1' },
        { number: 3030, content: 'GOSUB *DRAWMARK' },
        { number: 3040, content: 'IF Y * W + X = GIDX THEN GOTO 3300' },
        { number: 3050, content: 'IF Y = 0 THEN GOTO 3100' },
        { number: 3055, content: 'IF WN(Y * W + X) = 1 THEN GOTO 3100' },
        { number: 3060, content: 'IDX = (Y - 1) * W + X' },
        { number: 3070, content: 'IF VS(IDX) = 1 THEN GOTO 3100' },
        { number: 3080, content: 'NX = X' },
        { number: 3085, content: 'NY = Y - 1' },
        { number: 3090, content: 'GOSUB *DESCEND' },
        { number: 3095, content: 'IF FOUND = 1 THEN RETURN' },
        { number: 3100, content: 'IF X = W - 1 THEN GOTO 3150' },
        { number: 3105, content: 'IF WL(Y * W + X + 1) = 1 THEN GOTO 3150' },
        { number: 3110, content: 'IDX = Y * W + X + 1' },
        { number: 3120, content: 'IF VS(IDX) = 1 THEN GOTO 3150' },
        { number: 3130, content: 'NX = X + 1' },
        { number: 3135, content: 'NY = Y' },
        { number: 3140, content: 'GOSUB *DESCEND' },
        { number: 3145, content: 'IF FOUND = 1 THEN RETURN' },
        { number: 3150, content: 'IF Y = H - 1 THEN GOTO 3200' },
        { number: 3155, content: 'IF WN((Y + 1) * W + X) = 1 THEN GOTO 3200' },
        { number: 3160, content: 'IDX = (Y + 1) * W + X' },
        { number: 3170, content: 'IF VS(IDX) = 1 THEN GOTO 3200' },
        { number: 3180, content: 'NX = X' },
        { number: 3185, content: 'NY = Y + 1' },
        { number: 3190, content: 'GOSUB *DESCEND' },
        { number: 3195, content: 'IF FOUND = 1 THEN RETURN' },
        { number: 3200, content: 'IF X = 0 THEN GOTO 3250' },
        { number: 3205, content: 'IF WL(Y * W + X) = 1 THEN GOTO 3250' },
        { number: 3210, content: 'IDX = Y * W + X - 1' },
        { number: 3220, content: 'IF VS(IDX) = 1 THEN GOTO 3250' },
        { number: 3230, content: 'NX = X - 1' },
        { number: 3235, content: 'NY = Y' },
        { number: 3240, content: 'GOSUB *DESCEND' },
        { number: 3245, content: 'IF FOUND = 1 THEN RETURN' },
        { number: 3250, content: 'RETURN' },
        { number: 3300, content: 'FOUND = 1' },
        { number: 3310, content: 'RETURN' },
        { number: 4000, content: '*DESCEND' },
        { number: 4010, content: 'SX(SP) = NX' },
        { number: 4020, content: 'SY(SP) = NY' },
        { number: 4030, content: 'SP = SP + 1' },
        { number: 4040, content: 'X = NX' },
        { number: 4050, content: 'Y = NY' },
        { number: 4060, content: 'WAIT 0.02' },
        { number: 4070, content: 'GOSUB *SOLVE' },
        { number: 4080, content: 'IF FOUND = 1 THEN RETURN' },
        { number: 4090, content: 'SP = SP - 1' },
        { number: 4100, content: 'X = SX(SP - 1)' },
        { number: 4110, content: 'Y = SY(SP - 1)' },
        { number: 4120, content: 'RETURN' },
        { number: 5000, content: '*DRAWMAZE' },
        { number: 5010, content: 'LINE (OX,OY)-(OX+W*CS,OY),WHITE' },
        { number: 5020, content: 'LINE (OX,OY+CS)-(OX,OY+H*CS),WHITE' },
        { number: 5030, content: 'LINE (OX+W*CS,OY)-(OX+W*CS,OY+(H-1)*CS),WHITE' },
        { number: 5040, content: 'LINE (OX,OY+H*CS)-(OX+W*CS,OY+H*CS),WHITE' },
        { number: 5050, content: 'FOR DI = 0 TO H - 1' },
        { number: 5060, content: 'FOR DJ = 0 TO W - 1' },
        { number: 5070, content: 'IDX = DI * W + DJ' },
        { number: 5080, content: 'IF DI = 0 THEN GOTO 5110' },
        { number: 5090, content: 'IF WN(IDX) = 0 THEN GOTO 5110' },
        { number: 5100, content: 'LINE (OX+DJ*CS,OY+DI*CS)-(OX+(DJ+1)*CS,OY+DI*CS),WHITE' },
        { number: 5110, content: 'IF DJ = 0 THEN GOTO 5140' },
        { number: 5120, content: 'IF WL(IDX) = 0 THEN GOTO 5140' },
        { number: 5130, content: 'LINE (OX+DJ*CS,OY+DI*CS)-(OX+DJ*CS,OY+(DI+1)*CS),WHITE' },
        { number: 5140, content: 'NEXT' },
        { number: 5150, content: 'NEXT' },
        { number: 5160, content: 'CIRCLE (OX-12,OY+CS/2),5,GREEN' },
        { number: 5170, content: 'LINE (OX-7,OY+CS/2)-(OX,OY+CS/2),GREEN' },
        { number: 5180, content: 'CIRCLE (OX+W*CS+12,OY+(H-1)*CS+CS/2),5,RED' },
        { number: 5190, content: 'LINE (OX+W*CS,OY+(H-1)*CS+CS/2)-(OX+W*CS+7,OY+(H-1)*CS+CS/2),RED' },
        { number: 5200, content: 'RETURN' },
        { number: 6000, content: '*DRAWMARK' },
        { number: 6010, content: 'PX = OX + X * CS + CS / 2' },
        { number: 6020, content: 'PY = OY + Y * CS + CS / 2' },
        { number: 6030, content: 'CIRCLE (PX,PY),3,MAGENTA' },
        { number: 6040, content: 'RETURN' }
    ],
    'glass.bas': [
        { number: 10, content: 'CLS 3' },
        { number: 20, content: 'NP = 8' },
        { number: 30, content: 'NA = 12' },
        { number: 40, content: 'DIM YP(7)' },
        { number: 50, content: 'DIM RP(7)' },
        { number: 60, content: 'DIM VX(95)' },
        { number: 70, content: 'DIM VY(95)' },
        { number: 80, content: 'DIM VK(95)' },
        { number: 90, content: 'DIM CT(11)' },
        { number: 100, content: 'DIM ST(11)' },
        { number: 110, content: 'YP(0) = 0' },
        { number: 120, content: 'RP(0) = 0.6' },
        { number: 130, content: 'YP(1) = 0.1' },
        { number: 140, content: 'RP(1) = 0.6' },
        { number: 150, content: 'YP(2) = 0.15' },
        { number: 160, content: 'RP(2) = 0.08' },
        { number: 170, content: 'YP(3) = 1.1' },
        { number: 180, content: 'RP(3) = 0.08' },
        { number: 190, content: 'YP(4) = 1.2' },
        { number: 200, content: 'RP(4) = 0.3' },
        { number: 210, content: 'YP(5) = 1.5' },
        { number: 220, content: 'RP(5) = 0.5' },
        { number: 230, content: 'YP(6) = 1.9' },
        { number: 240, content: 'RP(6) = 0.55' },
        { number: 250, content: 'YP(7) = 2.2' },
        { number: 260, content: 'RP(7) = 0.45' },
        { number: 270, content: 'PI = 3.14159265' },
        { number: 280, content: 'P = 0.6' },
        { number: 290, content: 'CP = COS(P)' },
        { number: 300, content: 'SP = SIN(P)' },
        { number: 310, content: 'T = 0' },
        { number: 320, content: '*FRAME' },
        { number: 330, content: 'CLS 2' },
        { number: 340, content: 'TH = T * 0.05' },
        { number: 350, content: 'FOR J = 0 TO NA - 1' },
        { number: 360, content: 'AN = TH + J * 2 * PI / NA' },
        { number: 370, content: 'CT(J) = COS(AN)' },
        { number: 380, content: 'ST(J) = SIN(AN)' },
        { number: 390, content: 'NEXT' },
        { number: 400, content: 'FOR I = 0 TO NP - 1' },
        { number: 410, content: 'RI = RP(I)' },
        { number: 420, content: 'Y0 = YP(I) - 1.1' },
        { number: 430, content: 'FOR J = 0 TO NA - 1' },
        { number: 440, content: 'X0 = RI * CT(J)' },
        { number: 450, content: 'Z0 = RI * ST(J)' },
        { number: 460, content: 'WX = X0' },
        { number: 470, content: 'WY = Y0 * CP + Z0 * SP' },
        { number: 480, content: 'WZ = -Y0 * SP + Z0 * CP + 3' },
        { number: 490, content: 'GOSUB *PROJ' },
        { number: 500, content: 'IDX = I * NA + J' },
        { number: 510, content: 'VX(IDX) = SX' },
        { number: 520, content: 'VY(IDX) = SY' },
        { number: 530, content: 'VK(IDX) = OK' },
        { number: 540, content: 'NEXT' },
        { number: 550, content: 'NEXT' },
        { number: 560, content: 'FOR I = 0 TO NP - 1' },
        { number: 570, content: 'FOR J = 0 TO NA - 1' },
        { number: 580, content: 'J2 = (J + 1) MOD NA' },
        { number: 590, content: 'K1 = I * NA + J' },
        { number: 600, content: 'K2 = I * NA + J2' },
        { number: 610, content: 'IF VK(K1) = 1 THEN IF VK(K2) = 1 THEN LINE (VX(K1),VY(K1))-(VX(K2),VY(K2)),MAGENTA' },
        { number: 620, content: 'NEXT' },
        { number: 630, content: 'NEXT' },
        { number: 640, content: 'FOR I = 0 TO NP - 2' },
        { number: 650, content: 'FOR J = 0 TO NA - 1' },
        { number: 660, content: 'K1 = I * NA + J' },
        { number: 670, content: 'K2 = (I + 1) * NA + J' },
        { number: 680, content: 'IF VK(K1) = 1 THEN IF VK(K2) = 1 THEN LINE (VX(K1),VY(K1))-(VX(K2),VY(K2)),CYAN' },
        { number: 690, content: 'NEXT' },
        { number: 700, content: 'NEXT' },
        { number: 710, content: 'T = T + 1' },
        { number: 720, content: 'WAIT 0.05' },
        { number: 730, content: 'GOTO *FRAME' },
        { number: 740, content: '*PROJ' },
        { number: 750, content: 'OK = 1' },
        { number: 760, content: 'IF WZ < 0.5 THEN OK = 0' },
        { number: 770, content: 'IF OK = 0 THEN RETURN' },
        { number: 780, content: 'SX = 320 + 200 * WX / WZ' },
        { number: 790, content: 'SY = 200 - 200 * WY / WZ' },
        { number: 800, content: 'RETURN' }
    ],
    'qsort.bas': [
        { number: 10, content: 'CLS 3' },
        { number: 20, content: 'N = 100' },
        { number: 30, content: 'DIM A(100)' },
        { number: 40, content: 'DIM SL(200)' },
        { number: 50, content: 'DIM SH(200)' },
        { number: 60, content: 'FOR I = 0 TO N - 1' },
        { number: 70, content: 'A(I) = INT(RND(100)) + 1' },
        { number: 80, content: 'NEXT' },
        { number: 90, content: 'PRINT "QUICKSORT - 100 ELEMENTS"' },
        { number: 100, content: 'GOSUB *DRAWALL' },
        { number: 110, content: 'WAIT' },
        { number: 120, content: 'SP = 0' },
        { number: 130, content: 'SL(SP) = 0' },
        { number: 140, content: 'SH(SP) = N - 1' },
        { number: 150, content: 'SP = SP + 1' },
        { number: 160, content: 'IF SP = 0 THEN GOTO 350' },
        { number: 170, content: 'SP = SP - 1' },
        { number: 180, content: 'LOW = SL(SP)' },
        { number: 190, content: 'HIGH = SH(SP)' },
        { number: 200, content: 'IF LOW >= HIGH THEN GOTO 160' },
        { number: 210, content: 'GOSUB *PART' },
        { number: 220, content: 'SL(SP) = LOW' },
        { number: 230, content: 'SH(SP) = P - 1' },
        { number: 240, content: 'SP = SP + 1' },
        { number: 250, content: 'SL(SP) = P + 1' },
        { number: 260, content: 'SH(SP) = HIGH' },
        { number: 270, content: 'SP = SP + 1' },
        { number: 280, content: 'GOSUB *DRAWALL' },
        { number: 290, content: 'WAIT 0.05' },
        { number: 300, content: 'GOTO 160' },
        { number: 350, content: 'PRINT "DONE!"' },
        { number: 360, content: 'GOSUB *DRAWALL' },
        { number: 370, content: 'END' },
        { number: 500, content: '*PART' },
        { number: 510, content: 'PIVOT = A(HIGH)' },
        { number: 520, content: 'I = LOW - 1' },
        { number: 530, content: 'FOR J = LOW TO HIGH - 1' },
        { number: 540, content: 'IF A(J) <= PIVOT THEN GOSUB *INCSWAP' },
        { number: 550, content: 'NEXT' },
        { number: 560, content: 'I = I + 1' },
        { number: 570, content: 'T = A(I)' },
        { number: 580, content: 'A(I) = A(HIGH)' },
        { number: 590, content: 'A(HIGH) = T' },
        { number: 600, content: 'P = I' },
        { number: 610, content: 'RETURN' },
        { number: 700, content: '*INCSWAP' },
        { number: 710, content: 'I = I + 1' },
        { number: 720, content: 'T = A(I)' },
        { number: 730, content: 'A(I) = A(J)' },
        { number: 740, content: 'A(J) = T' },
        { number: 750, content: 'RETURN' },
        { number: 800, content: '*DRAWALL' },
        { number: 810, content: 'CLS 2' },
        { number: 820, content: 'FOR K = 0 TO N - 1' },
        { number: 830, content: 'V = A(K)' },
        { number: 840, content: 'BX = 30 + K * 6' },
        { number: 850, content: 'BY = 380 - V * 3' },
        { number: 860, content: 'LINE (BX,BY)-(BX,380),CYAN' },
        { number: 870, content: 'NEXT' },
        { number: 880, content: 'RETURN' }
    ],
    'bubble.bas': [
        { number: 10, content: 'CLS 3' },
        { number: 20, content: 'N = 100' },
        { number: 30, content: 'DIM A(100)' },
        { number: 40, content: 'FOR I = 0 TO N - 1' },
        { number: 50, content: 'A(I) = INT(RND(100)) + 1' },
        { number: 60, content: 'NEXT' },
        { number: 70, content: 'PRINT "BUBBLE SORT - 100 ELEMENTS"' },
        { number: 80, content: 'GOSUB *DRAWALL' },
        { number: 90, content: 'WAIT' },
        { number: 100, content: 'FOR I = 0 TO N - 2' },
        { number: 110, content: 'FOR J = 0 TO N - 2 - I' },
        { number: 120, content: 'IF A(J) > A(J+1) THEN GOSUB *SWAP' },
        { number: 130, content: 'NEXT' },
        { number: 140, content: 'GOSUB *DRAWALL' },
        { number: 150, content: 'WAIT 0.05' },
        { number: 160, content: 'NEXT' },
        { number: 170, content: 'PRINT "DONE!"' },
        { number: 180, content: 'END' },
        { number: 500, content: '*SWAP' },
        { number: 510, content: 'T = A(J)' },
        { number: 520, content: 'A(J) = A(J+1)' },
        { number: 530, content: 'A(J+1) = T' },
        { number: 540, content: 'RETURN' },
        { number: 700, content: '*DRAWALL' },
        { number: 710, content: 'CLS 2' },
        { number: 720, content: 'FOR K = 0 TO N - 1' },
        { number: 730, content: 'V = A(K)' },
        { number: 740, content: 'BX = 30 + K * 6' },
        { number: 750, content: 'BY = 380 - V * 3' },
        { number: 760, content: 'LINE (BX,BY)-(BX,380),CYAN' },
        { number: 770, content: 'NEXT' },
        { number: 780, content: 'RETURN' }
    ],
    'koch.bas': [
        { number: 10, content: 'CLS 3' },
        { number: 20, content: 'X = 50' },
        { number: 30, content: 'Y = 280' },
        { number: 40, content: 'A = 0' },
        { number: 50, content: 'L = 486' },
        { number: 60, content: 'D = 4' },
        { number: 70, content: 'GOSUB *KOCH' },
        { number: 80, content: 'END' },
        { number: 100, content: '*KOCH' },
        { number: 110, content: 'IF D > 0 THEN GOTO 200' },
        { number: 120, content: 'GOSUB *DRAW' },
        { number: 130, content: 'RETURN' },
        { number: 200, content: 'D = D - 1' },
        { number: 210, content: 'L = L / 3' },
        { number: 220, content: 'GOSUB *KOCH' },
        { number: 230, content: 'A = A + 60' },
        { number: 240, content: 'GOSUB *KOCH' },
        { number: 250, content: 'A = A - 120' },
        { number: 260, content: 'GOSUB *KOCH' },
        { number: 270, content: 'A = A + 60' },
        { number: 280, content: 'GOSUB *KOCH' },
        { number: 290, content: 'D = D + 1' },
        { number: 300, content: 'L = L * 3' },
        { number: 310, content: 'RETURN' },
        { number: 500, content: '*DRAW' },
        { number: 510, content: 'RAD = A * 0.01745329' },
        { number: 520, content: 'X2 = X + L * COS(RAD)' },
        { number: 530, content: 'Y2 = Y - L * SIN(RAD)' },
        { number: 540, content: 'LINE (X,Y)-(X2,Y2),CYAN' },
        { number: 550, content: 'X = X2' },
        { number: 560, content: 'Y = Y2' },
        { number: 570, content: 'RETURN' }
    ],
    'dragon.bas': [
        { number: 10, content: 'CLS 3' },
        { number: 20, content: 'X = 200' },
        { number: 30, content: 'Y = 250' },
        { number: 40, content: 'A = 0' },
        { number: 50, content: 'L = 15' },
        { number: 60, content: 'D = 8' },
        { number: 70, content: 'GOSUB *DRAGA' },
        { number: 80, content: 'END' },
        { number: 100, content: '*DRAGA' },
        { number: 110, content: 'IF D > 0 THEN GOTO 200' },
        { number: 120, content: 'GOSUB *DRAW' },
        { number: 130, content: 'RETURN' },
        { number: 200, content: 'D = D - 1' },
        { number: 210, content: 'GOSUB *DRAGA' },
        { number: 220, content: 'A = A + 90' },
        { number: 230, content: 'GOSUB *DRAGB' },
        { number: 240, content: 'D = D + 1' },
        { number: 250, content: 'RETURN' },
        { number: 300, content: '*DRAGB' },
        { number: 310, content: 'IF D > 0 THEN GOTO 400' },
        { number: 320, content: 'GOSUB *DRAW' },
        { number: 330, content: 'RETURN' },
        { number: 400, content: 'D = D - 1' },
        { number: 410, content: 'GOSUB *DRAGA' },
        { number: 420, content: 'A = A - 90' },
        { number: 430, content: 'GOSUB *DRAGB' },
        { number: 440, content: 'D = D + 1' },
        { number: 450, content: 'RETURN' },
        { number: 500, content: '*DRAW' },
        { number: 510, content: 'RAD = A * 0.01745329' },
        { number: 520, content: 'X2 = X + L * COS(RAD)' },
        { number: 530, content: 'Y2 = Y - L * SIN(RAD)' },
        { number: 540, content: 'LINE (X,Y)-(X2,Y2),CYAN' },
        { number: 550, content: 'X = X2' },
        { number: 560, content: 'Y = Y2' },
        { number: 570, content: 'RETURN' }
    ],
    'hanoi.bas': [
        { number: 10, content: 'CLS 3' },
        { number: 20, content: 'D1=1' },
        { number: 30, content: 'D2=1' },
        { number: 40, content: 'D3=1' },
        { number: 50, content: 'GOSUB *DRAW' },
        { number: 60, content: 'PRINT "TOWER OF HANOI - 3 DISKS"' },
        { number: 70, content: 'PRINT "AUTO-ADVANCING EVERY 1 SECOND"' },
        { number: 80, content: 'WAIT' },
        { number: 90, content: 'PRINT "MOVE 1: A->C (DISK 1)"' },
        { number: 100, content: 'D1=3' },
        { number: 110, content: 'GOSUB *DRAW' },
        { number: 120, content: 'WAIT' },
        { number: 130, content: 'PRINT "MOVE 2: A->B (DISK 2)"' },
        { number: 140, content: 'D2=2' },
        { number: 150, content: 'GOSUB *DRAW' },
        { number: 160, content: 'WAIT' },
        { number: 170, content: 'PRINT "MOVE 3: C->B (DISK 1)"' },
        { number: 180, content: 'D1=2' },
        { number: 190, content: 'GOSUB *DRAW' },
        { number: 200, content: 'WAIT' },
        { number: 210, content: 'PRINT "MOVE 4: A->C (DISK 3)"' },
        { number: 220, content: 'D3=3' },
        { number: 230, content: 'GOSUB *DRAW' },
        { number: 240, content: 'WAIT' },
        { number: 250, content: 'PRINT "MOVE 5: B->A (DISK 1)"' },
        { number: 260, content: 'D1=1' },
        { number: 270, content: 'GOSUB *DRAW' },
        { number: 280, content: 'WAIT' },
        { number: 290, content: 'PRINT "MOVE 6: B->C (DISK 2)"' },
        { number: 300, content: 'D2=3' },
        { number: 310, content: 'GOSUB *DRAW' },
        { number: 320, content: 'WAIT' },
        { number: 330, content: 'PRINT "MOVE 7: A->C (DISK 1)"' },
        { number: 340, content: 'D1=3' },
        { number: 350, content: 'GOSUB *DRAW' },
        { number: 360, content: 'PRINT "COMPLETE!"' },
        { number: 370, content: 'END' },
        { number: 1000, content: '*DRAW' },
        { number: 1010, content: 'CLS 2' },
        { number: 1020, content: 'LINE (130,280)-(130,400),WHITE' },
        { number: 1030, content: 'LINE (330,280)-(330,400),WHITE' },
        { number: 1040, content: 'LINE (530,280)-(530,400),WHITE' },
        { number: 1050, content: 'LINE (50,400)-(610,400),WHITE' },
        { number: 1060, content: 'H1=0' },
        { number: 1070, content: 'H2=0' },
        { number: 1080, content: 'IF D2=D1 THEN H1=H1+1' },
        { number: 1090, content: 'IF D3=D1 THEN H1=H1+1' },
        { number: 1100, content: 'IF D3=D2 THEN H2=H2+1' },
        { number: 1110, content: 'X1=130+(D1-1)*200' },
        { number: 1120, content: 'X2=130+(D2-1)*200' },
        { number: 1130, content: 'X3=130+(D3-1)*200' },
        { number: 1140, content: 'Y1=370-H1*30' },
        { number: 1150, content: 'Y2=370-H2*30' },
        { number: 1160, content: 'CIRCLE (X1,Y1),10,CYAN' },
        { number: 1170, content: 'CIRCLE (X2,Y2),20,LIME' },
        { number: 1180, content: 'CIRCLE (X3,370),30,RED' },
        { number: 1190, content: 'RETURN' }
    ],
    'flight.bas': [
        { number: 10, content: 'CLS 3' },
        { number: 20, content: 'PRINT "WIREFRAME FLIGHT: TAKEOFF -> ORBIT -> RETURN -> LAND"' },
        { number: 30, content: 'PI = 3.14159265' },
        { number: 40, content: 'TX = 0' },
        { number: 50, content: 'TZ = 25' },
        { number: 60, content: 'TW = 1.5' },
        { number: 70, content: 'TH = 12' },
        { number: 80, content: 'DIM TVX(8)' },
        { number: 90, content: 'DIM TVY(8)' },
        { number: 100, content: 'DIM TVZ(8)' },
        { number: 110, content: 'DIM TPX(8)' },
        { number: 120, content: 'DIM TPY(8)' },
        { number: 130, content: 'DIM TVK(8)' },
        { number: 140, content: 'TVX(0) = TX - TW' },
        { number: 150, content: 'TVY(0) = 0' },
        { number: 160, content: 'TVZ(0) = TZ - TW' },
        { number: 170, content: 'TVX(1) = TX + TW' },
        { number: 180, content: 'TVY(1) = 0' },
        { number: 190, content: 'TVZ(1) = TZ - TW' },
        { number: 200, content: 'TVX(2) = TX + TW' },
        { number: 210, content: 'TVY(2) = 0' },
        { number: 220, content: 'TVZ(2) = TZ + TW' },
        { number: 230, content: 'TVX(3) = TX - TW' },
        { number: 240, content: 'TVY(3) = 0' },
        { number: 250, content: 'TVZ(3) = TZ + TW' },
        { number: 260, content: 'TVX(4) = TX - TW' },
        { number: 270, content: 'TVY(4) = TH' },
        { number: 280, content: 'TVZ(4) = TZ - TW' },
        { number: 290, content: 'TVX(5) = TX + TW' },
        { number: 300, content: 'TVY(5) = TH' },
        { number: 310, content: 'TVZ(5) = TZ - TW' },
        { number: 320, content: 'TVX(6) = TX + TW' },
        { number: 330, content: 'TVY(6) = TH' },
        { number: 340, content: 'TVZ(6) = TZ + TW' },
        { number: 350, content: 'TVX(7) = TX - TW' },
        { number: 360, content: 'TVY(7) = TH' },
        { number: 370, content: 'TVZ(7) = TZ + TW' },
        { number: 371, content: 'DIM RGX(6)' },
        { number: 372, content: 'DIM RGZ(6)' },
        { number: 373, content: 'DIM RPX(6)' },
        { number: 374, content: 'DIM RPY(6)' },
        { number: 375, content: 'DIM RGK(6)' },
        { number: 376, content: 'FOR I = 0 TO 5' },
        { number: 377, content: 'RGX(I) = TX + 3 * SIN(I * 2 * PI / 6)' },
        { number: 378, content: 'RGZ(I) = TZ + 3 * COS(I * 2 * PI / 6)' },
        { number: 379, content: 'NEXT' },
        { number: 380, content: 'CX = 0' },
        { number: 381, content: 'DIM LSX(12)' },
        { number: 382, content: 'DIM LSY(12)' },
        { number: 383, content: 'DIM LSK(12)' },
        { number: 384, content: 'DIM RSX(12)' },
        { number: 385, content: 'DIM RSY(12)' },
        { number: 386, content: 'DIM RSK(12)' },
        { number: 390, content: 'CY = 0' },
        { number: 400, content: 'CZ = -10' },
        { number: 410, content: 'HD = 0' },
        { number: 420, content: 'T = 0' },
        { number: 421, content: 'DIM PA(8)' },
        { number: 422, content: 'PA(0) = -8' },
        { number: 423, content: 'PA(1) = 8' },
        { number: 424, content: 'PA(2) = -12' },
        { number: 425, content: 'PA(3) = 12' },
        { number: 426, content: 'PA(4) = 8' },
        { number: 427, content: 'PA(5) = 13' },
        { number: 428, content: 'PA(6) = 22' },
        { number: 429, content: 'PA(7) = 32' },
        { number: 430, content: '*FRAME' },
        { number: 440, content: 'IF T < 70 THEN GOTO *PH1' },
        { number: 450, content: 'IF T < 130 THEN GOTO *PH2' },
        { number: 460, content: 'IF T < 330 THEN GOTO *PH3' },
        { number: 470, content: 'IF T < 380 THEN GOTO *PH4' },
        { number: 480, content: 'IF T < 440 THEN GOTO *PH5' },
        { number: 490, content: 'IF T < 560 THEN GOTO *PH6' },
        { number: 500, content: 'GOTO *DONE' },
        { number: 510, content: '*PH1' },
        { number: 520, content: 'PR = T / 70' },
        { number: 530, content: 'CY = PR * 8' },
        { number: 540, content: 'CZ = -10 + PR * 25' },
        { number: 550, content: 'CX = 0' },
        { number: 560, content: 'HD = 0' },
        { number: 570, content: 'GOTO *RENDER' },
        { number: 580, content: '*PH2' },
        { number: 590, content: 'PR = (T - 70) / 60' },
        { number: 600, content: 'CY = 8' },
        { number: 610, content: 'CZ = 15 + PR * 2' },
        { number: 620, content: 'CX = 0' },
        { number: 630, content: 'HD = 0' },
        { number: 640, content: 'GOTO *RENDER' },
        { number: 650, content: '*PH3' },
        { number: 660, content: 'PR = (T - 130) / 200' },
        { number: 670, content: 'PHI = PR * 2 * PI' },
        { number: 680, content: 'CX = TX + 8 * SIN(PHI)' },
        { number: 690, content: 'CZ = TZ - 8 * COS(PHI)' },
        { number: 700, content: 'CY = 8' },
        { number: 710, content: 'HD = 2 * PI - PHI' },
        { number: 720, content: 'GOTO *RENDER' },
        { number: 730, content: '*PH4' },
        { number: 740, content: 'PR = (T - 330) / 50' },
        { number: 750, content: 'CX = TX' },
        { number: 760, content: 'CY = 8' },
        { number: 770, content: 'CZ = TZ - 8' },
        { number: 780, content: 'HD = PR * PI' },
        { number: 790, content: 'GOTO *RENDER' },
        { number: 800, content: '*PH5' },
        { number: 810, content: 'PR = (T - 380) / 60' },
        { number: 820, content: 'CX = 0' },
        { number: 830, content: 'CY = 8' },
        { number: 840, content: 'CZ = (TZ - 8) - PR * 2' },
        { number: 850, content: 'HD = PI' },
        { number: 860, content: 'GOTO *RENDER' },
        { number: 870, content: '*PH6' },
        { number: 880, content: 'PR = (T - 440) / 120' },
        { number: 890, content: 'CX = 0' },
        { number: 900, content: 'CY = 8 - PR * 8' },
        { number: 910, content: 'CZ = 15 - PR * 25' },
        { number: 920, content: 'IF CY < 0 THEN CY = 0' },
        { number: 930, content: 'HD = PI' },
        { number: 940, content: 'GOTO *RENDER' },
        { number: 950, content: '*RENDER' },
        { number: 960, content: 'CHD = COS(HD)' },
        { number: 970, content: 'SHD = SIN(HD)' },
        { number: 975, content: 'BA = 0' },
        { number: 976, content: 'IF T >= 130 THEN IF T < 380 THEN BA = -0.3' },
        { number: 977, content: 'CBA = COS(BA)' },
        { number: 978, content: 'SBA = SIN(BA)' },
        { number: 980, content: 'CLS 2' },
        { number: 990, content: 'FOR K = 0 TO 5' },
        { number: 991, content: 'TH3 = K * PI / 3 + 0.2' },
        { number: 992, content: 'WX = 50 * SIN(TH3)' },
        { number: 993, content: 'WY = 12' },
        { number: 994, content: 'WZ = 50 * COS(TH3)' },
        { number: 995, content: 'GOSUB *PROJ' },
        { number: 996, content: 'IF OK = 1 THEN LINE (SX,SY)-(SX+1,SY),WHITE' },
        { number: 997, content: 'NEXT' },
        { number: 1010, content: 'LINE (320 - 320 * CBA, 200 - 320 * SBA)-(320 + 320 * CBA, 200 + 320 * SBA),YELLOW' },
        { number: 1020, content: 'FOR K = 0 TO 3' },
        { number: 1025, content: 'WX = PA(K)' },
        { number: 1030, content: 'WY = 0' },
        { number: 1035, content: 'WZ = PA(K + 4)' },
        { number: 1040, content: 'GOSUB *PROJ' },
        { number: 1045, content: 'PBX = SX' },
        { number: 1050, content: 'PBY = SY' },
        { number: 1055, content: 'PBK = OK' },
        { number: 1060, content: 'WY = 6' },
        { number: 1065, content: 'GOSUB *PROJ' },
        { number: 1070, content: 'IF PBK = 1 THEN IF OK = 1 THEN LINE (PBX,PBY)-(SX,SY),GREEN' },
        { number: 1075, content: 'NEXT' },
        { number: 1120, content: 'FOR K = 0 TO 11' },
        { number: 1125, content: 'WY = 0' },
        { number: 1130, content: 'WZ = -12 + K * 3' },
        { number: 1135, content: 'WX = 0' },
        { number: 1140, content: 'GOSUB *PROJ' },
        { number: 1145, content: 'IF OK = 1 THEN LINE (SX-4,SY)-(SX+4,SY),WHITE' },
        { number: 1150, content: 'WX = -1' },
        { number: 1155, content: 'GOSUB *PROJ' },
        { number: 1160, content: 'LSX(K) = SX' },
        { number: 1162, content: 'LSY(K) = SY' },
        { number: 1164, content: 'LSK(K) = OK' },
        { number: 1166, content: 'WX = 1' },
        { number: 1168, content: 'GOSUB *PROJ' },
        { number: 1170, content: 'RSX(K) = SX' },
        { number: 1172, content: 'RSY(K) = SY' },
        { number: 1174, content: 'RSK(K) = OK' },
        { number: 1180, content: 'NEXT' },
        { number: 1182, content: 'FOR K = 0 TO 10' },
        { number: 1183, content: 'K2 = K + 1' },
        { number: 1184, content: 'IF LSK(K) = 1 THEN IF LSK(K2) = 1 THEN LINE (LSX(K),LSY(K))-(LSX(K2),LSY(K2)),WHITE' },
        { number: 1185, content: 'IF RSK(K) = 1 THEN IF RSK(K2) = 1 THEN LINE (RSX(K),RSY(K))-(RSX(K2),RSY(K2)),WHITE' },
        { number: 1186, content: 'NEXT' },
        { number: 1190, content: 'FOR K = 0 TO 5' },
        { number: 1200, content: 'WX = RGX(K)' },
        { number: 1210, content: 'WY = 0' },
        { number: 1220, content: 'WZ = RGZ(K)' },
        { number: 1230, content: 'GOSUB *PROJ' },
        { number: 1240, content: 'RPX(K) = SX' },
        { number: 1250, content: 'RPY(K) = SY' },
        { number: 1260, content: 'RGK(K) = OK' },
        { number: 1270, content: 'NEXT' },
        { number: 1280, content: 'FOR K = 0 TO 5' },
        { number: 1290, content: 'K2 = (K + 1) MOD 6' },
        { number: 1300, content: 'IF RGK(K) = 1 THEN IF RGK(K2) = 1 THEN LINE (RPX(K),RPY(K))-(RPX(K2),RPY(K2)),MAGENTA' },
        { number: 1310, content: 'NEXT' },
        { number: 1420, content: 'FOR K = 0 TO 7' },
        { number: 1430, content: 'WX = TVX(K)' },
        { number: 1440, content: 'WY = TVY(K)' },
        { number: 1450, content: 'WZ = TVZ(K)' },
        { number: 1460, content: 'GOSUB *PROJ' },
        { number: 1470, content: 'TPX(K) = SX' },
        { number: 1480, content: 'TPY(K) = SY' },
        { number: 1490, content: 'TVK(K) = OK' },
        { number: 1500, content: 'NEXT' },
        { number: 1510, content: 'IF TVK(0) = 1 THEN IF TVK(1) = 1 THEN LINE (TPX(0),TPY(0))-(TPX(1),TPY(1)),CYAN' },
        { number: 1520, content: 'IF TVK(1) = 1 THEN IF TVK(2) = 1 THEN LINE (TPX(1),TPY(1))-(TPX(2),TPY(2)),CYAN' },
        { number: 1530, content: 'IF TVK(2) = 1 THEN IF TVK(3) = 1 THEN LINE (TPX(2),TPY(2))-(TPX(3),TPY(3)),CYAN' },
        { number: 1540, content: 'IF TVK(3) = 1 THEN IF TVK(0) = 1 THEN LINE (TPX(3),TPY(3))-(TPX(0),TPY(0)),CYAN' },
        { number: 1550, content: 'IF TVK(4) = 1 THEN IF TVK(5) = 1 THEN LINE (TPX(4),TPY(4))-(TPX(5),TPY(5)),CYAN' },
        { number: 1560, content: 'IF TVK(5) = 1 THEN IF TVK(6) = 1 THEN LINE (TPX(5),TPY(5))-(TPX(6),TPY(6)),CYAN' },
        { number: 1570, content: 'IF TVK(6) = 1 THEN IF TVK(7) = 1 THEN LINE (TPX(6),TPY(6))-(TPX(7),TPY(7)),CYAN' },
        { number: 1580, content: 'IF TVK(7) = 1 THEN IF TVK(4) = 1 THEN LINE (TPX(7),TPY(7))-(TPX(4),TPY(4)),CYAN' },
        { number: 1590, content: 'IF TVK(0) = 1 THEN IF TVK(4) = 1 THEN LINE (TPX(0),TPY(0))-(TPX(4),TPY(4)),CYAN' },
        { number: 1600, content: 'IF TVK(1) = 1 THEN IF TVK(5) = 1 THEN LINE (TPX(1),TPY(1))-(TPX(5),TPY(5)),CYAN' },
        { number: 1610, content: 'IF TVK(2) = 1 THEN IF TVK(6) = 1 THEN LINE (TPX(2),TPY(2))-(TPX(6),TPY(6)),CYAN' },
        { number: 1620, content: 'IF TVK(3) = 1 THEN IF TVK(7) = 1 THEN LINE (TPX(3),TPY(3))-(TPX(7),TPY(7)),CYAN' },
        { number: 1630, content: 'LINE (320 - 10 * CBA, 200 - 10 * SBA)-(320 + 10 * CBA, 200 + 10 * SBA),RED' },
        { number: 1640, content: 'LINE (320 + 10 * SBA, 200 - 10 * CBA)-(320 - 10 * SBA, 200 + 10 * CBA),RED' },
        { number: 1650, content: 'T = T + 1' },
        { number: 1660, content: 'WAIT 0.05' },
        { number: 1670, content: 'GOTO *FRAME' },
        { number: 1680, content: '*DONE' },
        { number: 1690, content: 'PRINT "FLIGHT COMPLETE"' },
        { number: 1700, content: 'END' },
        { number: 2000, content: '*PROJ' },
        { number: 2010, content: 'DX = WX - CX' },
        { number: 2020, content: 'DY = WY - CY' },
        { number: 2030, content: 'DZ = WZ - CZ' },
        { number: 2040, content: 'LX = DX * CHD - DZ * SHD' },
        { number: 2050, content: 'LZ = DX * SHD + DZ * CHD' },
        { number: 2060, content: 'LY = DY' },
        { number: 2070, content: 'OK = 1' },
        { number: 2080, content: 'IF LZ < 0.5 THEN OK = 0' },
        { number: 2090, content: 'IF OK = 0 THEN RETURN' },
        { number: 2100, content: 'SX = 320 + 200 * LX / LZ' },
        { number: 2110, content: 'SY = 200 - 200 * LY / LZ' },
        { number: 2120, content: 'RETURN' }
    ],
    'rescue.bas': [
        { number: 10, content: 'CLS 3' },
        { number: 20, content: 'PI = 3.14159265' },
        { number: 30, content: 'H = 5' },
        { number: 40, content: 'VX0 = 6' },
        { number: 50, content: 'VZ0 = 5' },
        { number: 60, content: 'CX = 0' },
        { number: 70, content: 'CY = 2.5' },
        { number: 80, content: 'CZ = -6' },
        { number: 90, content: 'DIM TX(3)' },
        { number: 100, content: 'DIM TZ(3)' },
        { number: 110, content: 'TX(0) = 0.5' },
        { number: 120, content: 'TZ(0) = 0.5' },
        { number: 130, content: 'TX(1) = 0.5' },
        { number: 140, content: 'TZ(1) = -0.5' },
        { number: 150, content: 'TX(2) = -0.5' },
        { number: 160, content: 'TZ(2) = -0.5' },
        { number: 170, content: 'TX(3) = -0.5' },
        { number: 180, content: 'TZ(3) = 0.5' },
        { number: 190, content: 'DIM TSX(3)' },
        { number: 200, content: 'DIM TSY(3)' },
        { number: 210, content: 'DIM TOK(3)' },
        { number: 220, content: 'T = 0' },
        { number: 230, content: '*FRAME' },
        { number: 240, content: 'CLS 2' },
        { number: 250, content: 'IF T < 30 THEN GOTO *PH1' },
        { number: 260, content: 'IF T < 90 THEN GOTO *PH2' },
        { number: 270, content: 'IF T < 105 THEN GOTO *PH3' },
        { number: 280, content: 'IF T < 120 THEN GOTO *PH4' },
        { number: 290, content: 'IF T < 135 THEN GOTO *PH5' },
        { number: 300, content: 'IF T < 195 THEN GOTO *PH6' },
        { number: 310, content: 'IF T < 225 THEN GOTO *PH7' },
        { number: 320, content: 'GOTO *PH8' },
        { number: 330, content: '*PH1' },
        { number: 340, content: 'DPX = 0' },
        { number: 350, content: 'DPY = T * H / 30' },
        { number: 360, content: 'DPZ = 0' },
        { number: 370, content: 'GOTO *VPHASE' },
        { number: 380, content: '*PH2' },
        { number: 390, content: 'U = (T - 30) / 60' },
        { number: 400, content: 'DPX = U * VX0' },
        { number: 410, content: 'DPY = H' },
        { number: 420, content: 'DPZ = U * VZ0' },
        { number: 430, content: 'GOTO *VPHASE' },
        { number: 440, content: '*PH3' },
        { number: 450, content: 'U = (T - 90) / 15' },
        { number: 460, content: 'DPX = VX0' },
        { number: 470, content: 'DPY = H - U * (H - 1)' },
        { number: 480, content: 'DPZ = VZ0' },
        { number: 490, content: 'GOTO *VPHASE' },
        { number: 500, content: '*PH4' },
        { number: 510, content: 'DPX = VX0' },
        { number: 520, content: 'DPY = 1' },
        { number: 530, content: 'DPZ = VZ0' },
        { number: 540, content: 'GOTO *VPHASE' },
        { number: 550, content: '*PH5' },
        { number: 560, content: 'U = (T - 120) / 15' },
        { number: 570, content: 'DPX = VX0' },
        { number: 580, content: 'DPY = 1 + U * (H - 1)' },
        { number: 590, content: 'DPZ = VZ0' },
        { number: 600, content: 'GOTO *VPHASE' },
        { number: 610, content: '*PH6' },
        { number: 620, content: 'U = (T - 135) / 60' },
        { number: 630, content: 'DPX = VX0 * (1 - U)' },
        { number: 640, content: 'DPY = H' },
        { number: 650, content: 'DPZ = VZ0 * (1 - U)' },
        { number: 660, content: 'GOTO *VPHASE' },
        { number: 670, content: '*PH7' },
        { number: 680, content: 'U = (T - 195) / 30' },
        { number: 690, content: 'DPX = 0' },
        { number: 700, content: 'DPY = H * (1 - U)' },
        { number: 710, content: 'DPZ = 0' },
        { number: 720, content: 'GOTO *VPHASE' },
        { number: 730, content: '*PH8' },
        { number: 740, content: 'DPX = 0' },
        { number: 750, content: 'DPY = 0' },
        { number: 760, content: 'DPZ = 0' },
        { number: 770, content: '*VPHASE' },
        { number: 780, content: 'IF T < 105 THEN GOTO *VP1' },
        { number: 790, content: 'IF T < 120 THEN GOTO *VP2' },
        { number: 800, content: 'GOTO *VP3' },
        { number: 810, content: '*VP1' },
        { number: 820, content: 'VPX = VX0' },
        { number: 830, content: 'VPY = 0' },
        { number: 840, content: 'VPZ = VZ0' },
        { number: 850, content: 'GOTO *VPEND' },
        { number: 860, content: '*VP2' },
        { number: 870, content: 'U = (T - 105) / 15' },
        { number: 880, content: 'VPX = VX0' },
        { number: 890, content: 'VPY = U' },
        { number: 900, content: 'VPZ = VZ0' },
        { number: 910, content: 'GOTO *VPEND' },
        { number: 920, content: '*VP3' },
        { number: 930, content: 'VPX = DPX' },
        { number: 940, content: 'VPY = DPY - 0.7' },
        { number: 950, content: 'VPZ = DPZ' },
        { number: 955, content: 'IF VPY < 0 THEN VPY = 0' },
        { number: 960, content: '*VPEND' },
        { number: 970, content: 'VAR = 0.5 + 0.4 * SIN(T * 0.5)' },
        { number: 980, content: 'SVAR = SIN(VAR)' },
        { number: 990, content: 'CVAR = COS(VAR)' },
        { number: 1000, content: 'FOR I = 0 TO 2' },
        { number: 1010, content: 'ZL = I * 4' },
        { number: 1020, content: 'WX = -5' },
        { number: 1030, content: 'WY = 0' },
        { number: 1040, content: 'WZ = ZL' },
        { number: 1050, content: 'GOSUB *PROJ' },
        { number: 1060, content: 'GSX = SX' },
        { number: 1070, content: 'GSY = SY' },
        { number: 1080, content: 'GOK = OK' },
        { number: 1090, content: 'WX = 5' },
        { number: 1100, content: 'GOSUB *PROJ' },
        { number: 1110, content: 'IF GOK = 1 THEN IF OK = 1 THEN LINE (GSX,GSY)-(SX,SY),BLUE' },
        { number: 1120, content: 'NEXT' },
        { number: 1130, content: 'FOR I = 0 TO 2' },
        { number: 1140, content: 'XL = -5 + I * 5' },
        { number: 1150, content: 'WX = XL' },
        { number: 1160, content: 'WY = 0' },
        { number: 1170, content: 'WZ = -2' },
        { number: 1180, content: 'GOSUB *PROJ' },
        { number: 1190, content: 'GSX = SX' },
        { number: 1200, content: 'GSY = SY' },
        { number: 1210, content: 'GOK = OK' },
        { number: 1220, content: 'WZ = 10' },
        { number: 1230, content: 'GOSUB *PROJ' },
        { number: 1240, content: 'IF GOK = 1 THEN IF OK = 1 THEN LINE (GSX,GSY)-(SX,SY),BLUE' },
        { number: 1250, content: 'NEXT' },
        { number: 1260, content: 'WX = VPX' },
        { number: 1270, content: 'WY = VPY' },
        { number: 1280, content: 'WZ = VPZ' },
        { number: 1290, content: 'GOSUB *PROJ' },
        { number: 1300, content: 'SBSX = SX' },
        { number: 1310, content: 'SBSY = SY' },
        { number: 1320, content: 'SBOK = OK' },
        { number: 1330, content: 'WY = VPY + 1.4' },
        { number: 1340, content: 'GOSUB *PROJ' },
        { number: 1350, content: 'SHSX = SX' },
        { number: 1360, content: 'SHSY = SY' },
        { number: 1370, content: 'SHOK = OK' },
        { number: 1380, content: 'WY = VPY + 1.7' },
        { number: 1390, content: 'GOSUB *PROJ' },
        { number: 1400, content: 'IF SBOK = 1 THEN IF SHOK = 1 THEN LINE (SBSX,SBSY)-(SHSX,SHSY),GREEN' },
        { number: 1405, content: 'HR = 75 / (VPZ - CZ)' },
        { number: 1410, content: 'IF OK = 1 THEN CIRCLE (SX,SY),HR,GREEN' },
        { number: 1420, content: 'WX = VPX - SVAR * 0.5' },
        { number: 1430, content: 'WY = VPY + 1.4 + CVAR * 0.5' },
        { number: 1440, content: 'WZ = VPZ' },
        { number: 1450, content: 'GOSUB *PROJ' },
        { number: 1460, content: 'IF SHOK = 1 THEN IF OK = 1 THEN LINE (SHSX,SHSY)-(SX,SY),GREEN' },
        { number: 1470, content: 'WX = VPX + SVAR * 0.5' },
        { number: 1480, content: 'GOSUB *PROJ' },
        { number: 1490, content: 'IF SHOK = 1 THEN IF OK = 1 THEN LINE (SHSX,SHSY)-(SX,SY),GREEN' },
        { number: 1500, content: 'WX = DPX' },
        { number: 1510, content: 'WY = DPY' },
        { number: 1520, content: 'WZ = DPZ' },
        { number: 1530, content: 'GOSUB *PROJ' },
        { number: 1540, content: 'DCSX = SX' },
        { number: 1550, content: 'DCSY = SY' },
        { number: 1560, content: 'DCOK = OK' },
        { number: 1570, content: 'FOR I = 0 TO 3' },
        { number: 1580, content: 'WX = DPX + TX(I)' },
        { number: 1590, content: 'WY = DPY' },
        { number: 1600, content: 'WZ = DPZ + TZ(I)' },
        { number: 1610, content: 'GOSUB *PROJ' },
        { number: 1620, content: 'TSX(I) = SX' },
        { number: 1630, content: 'TSY(I) = SY' },
        { number: 1640, content: 'TOK(I) = OK' },
        { number: 1650, content: 'NEXT' },
        { number: 1660, content: 'FOR I = 0 TO 3' },
        { number: 1670, content: 'IF DCOK = 1 THEN IF TOK(I) = 1 THEN LINE (DCSX,DCSY)-(TSX(I),TSY(I)),YELLOW' },
        { number: 1680, content: 'NEXT' },
        { number: 1690, content: 'DR = 60 / (DPZ - CZ)' },
        { number: 1700, content: 'FOR I = 0 TO 3' },
        { number: 1710, content: 'IF TOK(I) = 1 THEN CIRCLE (TSX(I),TSY(I)),DR,CYAN' },
        { number: 1720, content: 'NEXT' },
        { number: 1730, content: 'T = T + 1' },
        { number: 1740, content: 'IF T >= 240 THEN T = 0' },
        { number: 1750, content: 'WAIT 0.05' },
        { number: 1760, content: 'GOTO *FRAME' },
        { number: 1770, content: '*PROJ' },
        { number: 1780, content: 'DX = WX - CX' },
        { number: 1790, content: 'DY = WY - CY' },
        { number: 1800, content: 'DZ = WZ - CZ' },
        { number: 1810, content: 'OK = 1' },
        { number: 1820, content: 'IF DZ < 0.5 THEN OK = 0' },
        { number: 1830, content: 'IF OK = 0 THEN RETURN' },
        { number: 1840, content: 'SX = 320 + 300 * DX / DZ' },
        { number: 1850, content: 'SY = 200 - 300 * DY / DZ' },
        { number: 1860, content: 'RETURN' }
    ]
};
for (const [name, prog] of Object.entries(sampleFiles)) {
    if (!localStorage.getItem(name)) {
        localStorage.setItem(name, JSON.stringify(prog));
    }
}
// Force-refresh hanoi.bas so existing users get the WAIT-based version.
localStorage.setItem('hanoi.bas', JSON.stringify(sampleFiles['hanoi.bas']));
// Force-refresh dragon.bas so existing users get the SLEN=15 version.
localStorage.setItem('dragon.bas', JSON.stringify(sampleFiles['dragon.bas']));
// Force-refresh koch.bas so existing users get the SLEN=6 version.
localStorage.setItem('koch.bas', JSON.stringify(sampleFiles['koch.bas']));
// Force-refresh bubble.bas to the 100-bar/random-init version.
localStorage.setItem('bubble.bas', JSON.stringify(sampleFiles['bubble.bas']));
// Force-refresh maze.bas to the recursive entry/exit version.
localStorage.setItem('maze.bas', JSON.stringify(sampleFiles['maze.bas']));
// Force-refresh flight.bas to the takeoff/orbit/return/land version.
localStorage.setItem('flight.bas', JSON.stringify(sampleFiles['flight.bas']));
// Force-refresh glass.bas to the perspective/Y-spin wine glass version.
localStorage.setItem('glass.bas', JSON.stringify(sampleFiles['glass.bas']));
// Force-refresh rescue.bas (drone SOS rescue) for existing users.
localStorage.setItem('rescue.bas', JSON.stringify(sampleFiles['rescue.bas']));
// Drop the obsolete dragon1.bas from earlier versions.
localStorage.removeItem('dragon1.bas');

// Pretty-print every program currently in localStorage and write it
// back, so all files visible via `files` are stored in the indented,
// formatted form (idempotent — re-running gives the same result).
(function migrateAllToPretty() {
    const keys = Object.keys(localStorage).filter(k => !k.startsWith('__'));
    for (const k of keys) {
        const data = localStorage.getItem(k);
        if (!data) continue;
        try {
            const prog = JSON.parse(data);
            if (Array.isArray(prog)) {
                prettifyProgram(prog);
                localStorage.setItem(k, JSON.stringify(prog));
            }
        } catch (e) { /* skip non-JSON entries */ }
    }
})();

// Boot banner
printLine('BASIC Emulator 04/29/2026 by Yasushi Kodama.');
printLine('Type HELP for commands. Use arrow keys to move the cursor freely.');
printLine();
printOkPrompt();

window.onload = () => screenEl.focus();

// If the page was opened with ?run=filename (or ?load=filename),
// auto-load (and optionally run) that file once the boot banner is up.
(function autoRunFromUrl() {
    try {
        const params = new URLSearchParams(window.location.search);
        const runTarget = params.get('run');
        const loadTarget = params.get('load');
        const target = runTarget || loadTarget;
        if (!target) return;
        loadProgram(target);
        if (runTarget) executeProgram();
    } catch (e) { /* ignore */ }
})();

// ============================================================
// View counter
// ============================================================
function updateViewCounter() {
    const el = document.getElementById('viewCounter');
    if (!el) return;

    // Local fallback: per-browser visit count (kept under "__" so it
    // does not show up in the BASIC FILES listing).
    const localKey = '__pageViewCount__';
    const localCount = parseInt(localStorage.getItem(localKey) || '0', 10) + 1;
    localStorage.setItem(localKey, String(localCount));
    el.textContent = `Views: ${localCount} (this browser)`;

    // Best-effort global counter via a free public API.  If the request
    // fails (offline, CORS, service down) we just keep the local number.
    fetch('https://api.counterapi.dev/v1/lecture-site44-com/basic-emu-pc20/up')
        .then(r => (r && r.ok) ? r.json() : null)
        .then(data => {
            if (data && typeof data.count === 'number') {
                el.textContent = `Total views: ${data.count}  (your visit #${localCount})`;
            }
        })
        .catch(() => { /* keep local-only display */ });
}

updateViewCounter();
