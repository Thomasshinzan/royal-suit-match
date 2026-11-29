/**
 * 2. 盤面操作・木箱ギミック・マッチ検出・重力落下エンジン (boardLogic.js)
 */
// 変化タイルのスート変化サイクル（♠→♥→♦→♣→♠…）
const CHANGER_CYCLE = ['spade', 'heart', 'diamond', 'club'];

// 変転タイルの2形態：☆（ワイルド）とお邪魔（ブロック）。tileDefs には
// 含めず tileMap にだけ登録するので、通常スポーンで出現することはない。
const FLIP_STAR_DEF = { id: 'wild', name: 'ワイルド', symbol: '☆\uFE0F', cssClass: 'suit-wild', scoreWeight: 1, spawnWeight: 0, type: 'special' };
const FLIP_BLOCK_DEF = { id: 'flipblock', name: 'お邪魔', symbol: '✖', cssClass: 'suit-flipblock', scoreWeight: 0, spawnWeight: 0, type: 'special' };

class RoyalMatchBoard {
  constructor(configData) {
    this.config = configData.boardConfig;
    this.tileDefs = configData.tiles;
    this.specialDefs = configData.specialCards || [];
    this.stages = configData.stages || (typeof STAGES !== 'undefined' ? STAGES : []);

    this.tileMap = new Map(this.tileDefs.map(t => [t.id, t]));
    this.tileMap.set(FLIP_STAR_DEF.id, FLIP_STAR_DEF);
    this.tileMap.set(FLIP_BLOCK_DEF.id, FLIP_BLOCK_DEF);
    this.specialMap = new Map(this.specialDefs.map(s => [s.id, s]));

    this.rows = this.config.rows;
    this.cols = this.config.cols;

    this.grid = [];
    this.holeSet = new Set();
    this.partitionSet = new Set();
    this.partitionHSet = new Set();
    this.partitionEls = [];
    this.score = 0;
    this.moves = this.config.initialMoves;
    this.combo = 0;
    this.isBusy = false;
    this.selectedCell = null;
    this.lastSwappedCells = [];
    this.nextTileUid = 1;
    this.dragStart = null;
    this.flipSuitId = null;
    this.columnLinks = new Map();
    this.wrapTargetCols = new Set();
    this.flipPhase = 'star';

    this.boardContainer = document.getElementById('board-container');
    this.gridBg = document.getElementById('grid-bg');
    this.tileLayer = document.getElementById('tile-layer');
    this.fxLayer = document.getElementById('fx-layer');
    this.overlay = document.getElementById('board-overlay');
    this.overlayTitle = document.getElementById('overlay-title');
    this.overlaySub = document.getElementById('overlay-sub');
    this.overlayBtn = document.getElementById('btn-overlay-restart');

    this.hudScore = document.getElementById('hud-score');
    this.hudMoves = document.getElementById('hud-moves');
    this.hudModeLabel = document.getElementById('hud-mode-label');
    this.hudCombo = document.getElementById('hud-combo');

    this.sound = new SoundEngine();
  }

  initGridBackground() {
    this.gridBg.innerHTML = '';
    for (let i = 0; i < this.rows * this.cols; i++) {
      const cell = document.createElement('div');
      cell.className = 'grid-cell';
      this.gridBg.appendChild(cell);
    }
    this.updateHoleBackground();
  }

  isHoleCell(r, c) {
    return this.holeSet.has(`${r},${c}`);
  }

  isBlockerCell(r, c) {
    return this.isHoleCell(r, c) || this.isCrateCell(r, c) || this.isFlipBlockCell(r, c);
  }

  setHoleMap(holeMap) {
    this.holeSet = new Set();
    if (holeMap) {
      for (let r = 0; r < this.rows; r++) {
        for (let c = 0; c < this.cols; c++) {
          if (holeMap[r]?.[c]) this.holeSet.add(`${r},${c}`);
        }
      }
    }
    this.updateHoleBackground();
  }

  updateHoleBackground() {
    if (!this.gridBg) return;
    Array.from(this.gridBg.children).forEach((cell, i) => {
      const r = Math.floor(i / this.cols);
      const c = i % this.cols;
      cell.classList.toggle('hole-cell', this.isHoleCell(r, c));
    });
  }

  // パーティション（仕切り）。partitionMap の 1 は、そのセルの右隣との
  // 間に仕切りがあることを表す。仕切り越しの横入れ替えはできない
  // （マッチ判定やスペシャルの効果は仕切りを越える）。
  setPartitionMap(partitionMap) {
    this.partitionSet = new Set();
    if (partitionMap) {
      for (let r = 0; r < this.rows; r++) {
        for (let c = 0; c < this.cols; c++) {
          if (partitionMap[r]?.[c]) this.partitionSet.add(`${r},${c}`);
        }
      }
    }
    this.renderPartitions();
  }

  // 横パーティション（上下の仕切り）。partitionHMap の 1 は、そのセルの
  // 下隣との間に仕切り（床）があることを表す。仕切り越しの縦入れ替えは
  // できず、タイルの落下も仕切りで止まる（マッチ判定は越える）。
  setPartitionHMap(partitionHMap) {
    this.partitionHSet = new Set();
    if (partitionHMap) {
      for (let r = 0; r < this.rows; r++) {
        for (let c = 0; c < this.cols; c++) {
          if (partitionHMap[r]?.[c]) this.partitionHSet.add(`${r},${c}`);
        }
      }
    }
    this.renderPartitions();
  }

  hasFloorBelow(r, c) {
    return this.partitionHSet.has(`${r},${c}`);
  }

  // 列リンク（折り返し）。wrapColumns は { 送り元列: 送り先列 } の対応表で、
  // 送り元列の最下段が送り先列の最上段につながっているものとして落下する
  // （送り先列の底で初めてトークンが回収される）。ステージ25で使用。
  setColumnLinks(wrapColumns) {
    this.columnLinks = new Map();
    this.wrapTargetCols = new Set();
    if (wrapColumns) {
      for (const [src, dst] of Object.entries(wrapColumns)) {
        this.columnLinks.set(Number(src), Number(dst));
        this.wrapTargetCols.add(Number(dst));
      }
    }
  }

  hasPartitionBetween(posA, posB) {
    if (!posA || !posB) return false;
    if (posA.r === posB.r && Math.abs(posA.c - posB.c) === 1) {
      const left = posA.c < posB.c ? posA : posB;
      return this.partitionSet.has(`${left.r},${left.c}`);
    }
    if (posA.c === posB.c && Math.abs(posA.r - posB.r) === 1) {
      const upper = posA.r < posB.r ? posA : posB;
      return this.partitionHSet.has(`${upper.r},${upper.c}`);
    }
    return false;
  }

  renderPartitions() {
    if (!this.fxLayer) return;
    for (const el of this.partitionEls) el.remove();
    this.partitionEls = [];
    const cellW = 100 / this.cols;
    const cellH = 100 / this.rows;
    for (const key of this.partitionSet) {
      const [r, c] = key.split(',').map(Number);
      const el = document.createElement('div');
      el.className = 'partition-wall';
      el.style.left = `${(c + 1) * cellW}%`;
      el.style.top = `${r * cellH}%`;
      el.style.height = `${cellH}%`;
      this.fxLayer.appendChild(el);
      this.partitionEls.push(el);
    }
    for (const key of this.partitionHSet) {
      const [r, c] = key.split(',').map(Number);
      const el = document.createElement('div');
      el.className = 'partition-wall-h';
      el.style.left = `${c * cellW}%`;
      el.style.top = `${(r + 1) * cellH}%`;
      el.style.width = `${cellW}%`;
      this.fxLayer.appendChild(el);
      this.partitionEls.push(el);
    }
  }

  isCrateCell(r, c) {
    return Boolean(this.grid[r]?.[c]?.isCrate);
  }

  isTokenCell(r, c) {
    return Boolean(this.grid[r]?.[c]?.isToken);
  }

  isFrozenCell(r, c) {
    return Boolean(this.grid[r]?.[c]?.isFrozen);
  }

  isFlipBlockCell(r, c) {
    const tile = this.grid[r]?.[c];
    return Boolean(tile?.isFlip && tile.flipForm === 'block');
  }

  // 凍結タイル：通常タイルに氷が付いた状態。入れ替えできず、
  // 消去される代わりに凍結が解除される（重力では落ちる）。
  setTileFrozen(tile) {
    if (!tile) return;
    tile.isFrozen = true;
    tile.el.classList.add('frozen-tile');
  }

  thawTile(tile) {
    if (!tile) return;
    tile.isFrozen = false;
    tile.el.classList.remove('frozen-tile');
    tile.el.classList.remove('matched');
    tile.el.classList.remove('skill-targeted');
  }

  // 変化タイル：通常タイルが1手ごとに ♠→♥→♦→♣→♠ と順に姿を変える。
  // 変化しただけではマッチしない（次の手で初めて揃う）。右下のバッジが
  // 次になるスート。スペシャル化すると変化は終わる。
  nextChangerSuitId(suitId) {
    const idx = CHANGER_CYCLE.indexOf(suitId);
    return CHANGER_CYCLE[(idx + 1) % CHANGER_CYCLE.length];
  }

  setTileChanger(tile) {
    if (!tile || tile.isCrate || tile.isToken || tile.specialId) return;
    if (!CHANGER_CYCLE.includes(tile.def.id)) {
      // サイクル外のスート（ジョーカー）は、ランダムなサイクル内スートに
      // 置き換えてから変化タイル化する（4手で必ず元のスートに戻る）
      const def = this.tileMap.get(CHANGER_CYCLE[Math.floor(Math.random() * CHANGER_CYCLE.length)]);
      if (def) {
        tile.el.classList.remove(tile.def.cssClass);
        tile.def = def;
        tile.el.classList.add(def.cssClass);
        const suitEl = tile.el.querySelector('.card-suit');
        if (suitEl) suitEl.textContent = def.symbol;
      }
    }
    tile.isChanger = true;
    tile.el.classList.add('changer-tile');
    this.refreshChangerBadge(tile);
  }

  clearTileChanger(tile) {
    if (!tile) return;
    tile.isChanger = false;
    tile.el.classList.remove('changer-tile');
    tile.el.querySelector('.changer-badge')?.remove();
  }

  refreshChangerBadge(tile) {
    if (!tile?.isChanger) return;
    const nextDef = this.tileMap.get(this.nextChangerSuitId(tile.def.id));
    if (!nextDef) return;
    let badge = tile.el.querySelector('.changer-badge');
    if (!badge) {
      badge = document.createElement('span');
      tile.el.appendChild(badge);
    }
    badge.textContent = nextDef.symbol;
    badge.className = `changer-badge ${nextDef.cssClass}`;
  }

  // 手を1つ消費し終えた後に呼ぶ：盤面の変化タイルをすべて次のスートへ進める
  advanceChangerTiles() {
    for (let r = 0; r < this.rows; r++) {
      for (let c = 0; c < this.cols; c++) {
        const tile = this.grid[r][c];
        if (!tile?.isChanger || tile.specialId) continue;
        const nextDef = this.tileMap.get(this.nextChangerSuitId(tile.def.id));
        if (!nextDef) continue;
        tile.el.classList.remove(tile.def.cssClass);
        tile.def = nextDef;
        tile.el.classList.add(nextDef.cssClass);
        const suitEl = tile.el.querySelector('.card-suit');
        if (suitEl) suitEl.textContent = nextDef.symbol;
        this.refreshChangerBadge(tile);
      }
    }
  }

  // 変転タイル：1手ごとに ☆（ワイルド）⇄ お邪魔（ブロック）を切り替える。
  // ☆はどのスートとも揃うワイルド。お邪魔は入れ替え・消去・落下が一切
  // できない。スペシャル化すると変転は終わる。
  setTileFlip(tile) {
    if (!tile || tile.isCrate || tile.isToken || tile.specialId) return;
    tile.isFlip = true;
    // 新しく変転タイルになるものも、盤面の現在のフェイズに合わせる
    tile.flipForm = this.flipPhase || 'star';
    this.refreshFlipVisual(tile);
  }

  clearTileFlip(tile) {
    if (!tile) return;
    tile.isFlip = false;
    tile.el.classList.remove('flip-tile', 'flip-block-form');
  }

  refreshFlipVisual(tile) {
    if (!tile?.isFlip) return;
    const isBlock = tile.flipForm === 'block';
    // ☆形態の姿：スート指定モード（flipSuitId）ではそのスート自体、
    // そうでなければ専用のワイルドタイル
    const starDef = this.flipSuitId ? (this.tileMap.get(this.flipSuitId) || FLIP_STAR_DEF) : FLIP_STAR_DEF;
    tile.el.classList.remove(FLIP_STAR_DEF.cssClass, starDef.cssClass, FLIP_BLOCK_DEF.cssClass);
    tile.def = isBlock ? FLIP_BLOCK_DEF : starDef;
    tile.el.classList.add(tile.def.cssClass, 'flip-tile');
    tile.el.classList.toggle('flip-block-form', isBlock);
    const suitEl = tile.el.querySelector('.card-suit');
    if (suitEl) suitEl.textContent = tile.def.symbol;
  }

  // 手を1つ消費し終えた後に呼ぶ：フェイズを切り替え、盤面の変転タイルを
  // すべて同じ形態に揃える（途中で出現したタイルも必ず同じ形態になる）
  flipTiles() {
    this.flipPhase = this.flipPhase === 'block' ? 'star' : 'block';
    for (let r = 0; r < this.rows; r++) {
      for (let c = 0; c < this.cols; c++) {
        const tile = this.grid[r][c];
        if (!tile?.isFlip || tile.specialId) continue;
        tile.flipForm = this.flipPhase;
        this.refreshFlipVisual(tile);
      }
    }
  }

  // 初期盤面に出来てしまったマッチを、通常タイルの引き直しで解消する
  // （ワイルド化した変転タイルの周囲で発生しうる）
  breakInitialMatches() {
    for (let attempt = 0; attempt < 30; attempt++) {
      const { cells } = this.findAllMatches();
      if (cells.length === 0) return;
      let changed = false;
      for (const { r, c } of cells) {
        const tile = this.grid[r][c];
        if (!tile || tile.isCrate || tile.isToken || tile.specialId || tile.isFrozen) continue;
        if (tile.isFlip && tile.flipForm === 'block') continue;
        const oldDef = tile.def;
        // 変化タイルはサイクル内のスートだけに引き直し、バッジも合わせる
        const def = this.pickSafeDefAt(r, c, tile.isChanger ? CHANGER_CYCLE : null);
        if (def) {
          tile.el.classList.remove(oldDef.cssClass);
          tile.el.classList.add(def.cssClass);
          const suitEl = tile.el.querySelector('.card-suit');
          if (suitEl) suitEl.textContent = def.symbol;
          if (tile.isChanger) this.refreshChangerBadge(tile);
          // 変転スートとの対応を引き直し結果に同期させる
          if (this.flipSuitId) {
            if (def.id === this.flipSuitId && !tile.isFlip) this.setTileFlip(tile);
            else if (def.id !== this.flipSuitId && tile.isFlip) this.clearTileFlip(tile);
          }
          changed = true;
        }
      }
      if (!changed) return;
    }
  }

  // (r,c) に置くと、そのマスを含むマッチが成立しないスートを返す
  pickSafeDefAt(r, c, restrictIds = null) {
    const tile = this.grid[r][c];
    if (!tile) return null;
    const original = tile.def;
    const pool = restrictIds ? this.tileDefs.filter(d => restrictIds.includes(d.id)) : this.tileDefs;
    const candidates = [...pool].sort(() => Math.random() - 0.5);
    for (const def of candidates) {
      if (def.id === original.id) continue;
      tile.def = def;
      const matched = this.findAllMatches().cells.some(cell => cell.r === r && cell.c === c);
      if (!matched) return def;
    }
    tile.def = original;
    return null;
  }

  // 破壊不可能トークン（👑クラウン）。マッチやスペシャルでは消えないが、
  // 入れ替えで動かすことはできる。最下段まで落ちたら回収される。
  createTokenObject(row, col) {
    const uid = this.nextTileUid++;
    const el = document.createElement('div');
    el.className = 'card-tile token-tile';
    el.dataset.uid = uid;
    el.innerHTML = `<span class="card-suit" style="font-size:1.55rem;">👑</span>`;

    const tokenObj = {
      uid,
      isToken: true,
      def: { id: 'token', name: 'クラウン', scoreWeight: 0 },
      specialId: null,
      row,
      col,
      el
    };

    this.applyTileCoordinates(el, row, col);
    this.tileLayer.appendChild(el);
    return tokenObj;
  }

  // 最下段に届いたトークンを回収し、落下した個数を返す
  collectDroppedTokens() {
    let dropped = 0;
    const bottom = this.rows - 1;
    for (let c = 0; c < this.cols; c++) {
      // 列リンクの送り元列の底は落下口ではなく、送り先列への折り返し口
      if (this.columnLinks.has(c)) continue;
      const tile = this.grid[bottom][c];
      if (tile?.isToken) {
        dropped++;
        if (this.recordTokenDroppedProgress) this.recordTokenDroppedProgress(1);
        this.spawnSparkles(bottom, c);
        tile.el.remove();
        this.grid[bottom][c] = null;
      }
    }
    if (dropped > 0 && this.updateStageObjectivesUI) this.updateStageObjectivesUI();
    return dropped;
  }

  // トークンを回収したら、その分を落下・補充して再度チェックする
  async collectDroppedTokensAndRefill() {
    let dropped = this.collectDroppedTokens();
    while (dropped > 0) {
      await this.applyGravityAndRefill();
      dropped = this.collectDroppedTokens();
    }
  }

  createCrateObject(row, col, hp = 1) {
    const uid = this.nextTileUid++;
    const el = document.createElement('div');
    el.className = `card-tile crate-tile hp-${hp}`;
    el.dataset.uid = uid;
    el.innerHTML = `<span class="card-suit" style="font-size:1.55rem;">📦</span>`;

    const crateObj = {
      uid,
      isCrate: true,
      hp,
      def: { id: 'crate', name: '木箱', scoreWeight: 1.5 },
      specialId: null,
      row,
      col,
      el
    };

    this.applyTileCoordinates(el, row, col);
    this.tileLayer.appendChild(el);
    return crateObj;
  }

  damageCratesAtCells(crateCoords) {
    let destroyedCount = 0;
    let damagedAny = false;

    for (const { r, c } of crateCoords) {
      const tile = this.grid[r]?.[c];
      if (!tile || !tile.isCrate) continue;

      damagedAny = true;
      tile.hp -= 1;
      this.spawnSparkles(r, c);

      if (tile.hp <= 0) {
        destroyedCount++;
        if (this.recordCrateDestroyedProgress) this.recordCrateDestroyedProgress(1);
        tile.el.classList.add('matched');
        const elRef = tile.el;
        setTimeout(() => elRef.remove(), this.config.timingsMs.matchPop);
        this.grid[r][c] = null;
      } else {
        tile.el.classList.remove('hp-2', 'damaged');
        tile.el.classList.add('hp-1', 'damaged');
      }
    }

    if (damagedAny) {
      this.sound.playCrateHit(destroyedCount > 0);
      if (this.updateStageObjectivesUI) this.updateStageObjectivesUI();
    }
    return destroyedCount;
  }

  getRandomTileDef(forbiddenIds = new Set()) {
    const candidates = this.tileDefs.filter(t => !forbiddenIds.has(t.id));
    const pool = candidates.length > 0 ? candidates : this.tileDefs;
    const totalWeight = pool.reduce((sum, t) => sum + (t.spawnWeight || 1), 0);
    let rand = Math.random() * totalWeight;
    for (const t of pool) {
      rand -= (t.spawnWeight || 1);
      if (rand <= 0) return t;
    }
    return pool[pool.length - 1];
  }

  pickRandomSubset(items, count) {
    const copy = [...items];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy.slice(0, count);
  }

  applyTileCoordinates(el, row, col) {
    const cellW = 100 / this.cols;
    const cellH = 100 / this.rows;
    el.style.width = `calc(${cellW}% - 4px)`;
    el.style.height = `calc(${cellH}% - 4px)`;
    el.style.left = `calc(${col * cellW}% + 2px)`;
    el.style.top = `calc(${row * cellH}% + 2px)`;
  }

  updateTilePosition(tile, newRow, newCol, isFalling = false) {
    if (!tile) return;
    tile.row = newRow;
    tile.col = newCol;
    tile.el.classList.toggle('falling', isFalling);
    this.applyTileCoordinates(tile.el, newRow, newCol);
  }

  createTileObject(def, targetRow, targetCol, spawnRow = targetRow, specialId = null) {
    const uid = this.nextTileUid++;
    const el = document.createElement('div');
    const specialDef = specialId ? this.specialMap.get(specialId) : null;

    el.className = `card-tile ${def.cssClass}`;
    if (specialDef) {
      el.classList.add('special-card', `rank-${specialDef.rank}`);
      el.innerHTML = `<span class="special-icon-main">${specialDef.icon}</span>`;
    } else {
      el.innerHTML = `<span class="card-suit">${def.symbol}</span>`;
    }
    el.dataset.uid = uid;

    const tileObj = { uid, def, specialId, row: targetRow, col: targetCol, el };
    this.applyTileCoordinates(el, spawnRow, targetCol);
    this.tileLayer.appendChild(el);
    return tileObj;
  }

  upgradeTileToSpecial(tile, specialId) {
    const specialDef = this.specialMap.get(specialId);
    if (!tile || !specialDef) return;

    if (tile.isChanger) this.clearTileChanger(tile);
    if (tile.isFlip) this.clearTileFlip(tile);
    tile.specialId = specialId;
    tile.el.classList.remove('matched', 'selected', 'hint', 'rank-J', 'rank-Q', 'rank-K', 'rank-A');
    tile.el.classList.add('special-card', `rank-${specialDef.rank}`);
    tile.el.innerHTML = `<span class="special-icon-main">${specialDef.icon}</span>`;
    if (typeof this.recordSpecialSpawnedProgress === 'function') this.recordSpecialSpawnedProgress(1, specialId);
  }

  findAllMatches() {
    const horizSet = new Set();
    const vertSet = new Set();
    const allSet = new Set();
    const wildAttrib = new Map();

    const SUITS = ['spade', 'heart', 'diamond', 'club', 'joker'];
    const isWildAt = (r, c) => this.grid[r]?.[c]?.def.id === 'wild';
    // マッチの対象にならないマス（ランがここで途切れる）
    const isLineBlocker = (r, c) => {
      const tile = this.grid[r]?.[c];
      return !tile || tile.isCrate || tile.isToken || this.isHoleCell(r, c) || (tile.isFlip && tile.flipForm === 'block');
    };

    // 区間内をスート別に走査する。ワイルド（☆）はどのスートのランにも
    // 加わるが、実タイルが1枚もないランはマッチにしない。
    const scanSegment = (seg, isHoriz) => {
      for (const suit of SUITS) {
        let run = [];
        const flushRun = () => {
          if (run.length >= this.config.minMatchLength && run.some(({ r, c }) => this.grid[r][c].def.id === suit)) {
            for (const { r, c } of run) {
              const key = `${r},${c}`;
              (isHoriz ? horizSet : vertSet).add(key);
              allSet.add(key);
              if (isWildAt(r, c)) {
                const prev = wildAttrib.get(key);
                if (!prev || run.length > prev.len || (run.length === prev.len && isHoriz && !prev.horiz)) {
                  wildAttrib.set(key, { suitId: suit, len: run.length, horiz: isHoriz });
                }
              }
            }
          }
          run = [];
        };
        for (const cell of seg) {
          const id = this.grid[cell.r][cell.c].def.id;
          if (id === suit || id === 'wild') {
            // ワイルド同士はランの中で隣り合えない（☆の塊が自動的に
            // マッチしてしまうのを防ぐバランス規則）
            if (id === 'wild' && run.length > 0) {
              const prev = run[run.length - 1];
              if (this.grid[prev.r][prev.c].def.id === 'wild') flushRun();
            }
            run.push(cell);
          } else flushRun();
        }
        flushRun();
      }
    };

    const scanLine = (cells, isHoriz) => {
      let seg = [];
      for (const cell of cells) {
        if (isLineBlocker(cell.r, cell.c)) {
          if (seg.length > 0) scanSegment(seg, isHoriz);
          seg = [];
        } else {
          seg.push(cell);
        }
      }
      if (seg.length > 0) scanSegment(seg, isHoriz);
    };

    for (let r = 0; r < this.rows; r++) {
      scanLine(Array.from({ length: this.cols }, (_, c) => ({ r, c })), true);
    }
    for (let c = 0; c < this.cols; c++) {
      scanLine(Array.from({ length: this.rows }, (_, r) => ({ r, c })), false);
    }

    // 各マッチセルの帰属スート（ワイルドは属したランのスートとして数える）
    const suitOf = (r, c) => {
      const tile = this.grid[r][c];
      if (!tile) return null;
      if (tile.def.id === 'wild') return wildAttrib.get(`${r},${c}`)?.suitId || null;
      return tile.def.id;
    };
    const cellSuits = new Map();
    for (const key of allSet) {
      const [r, c] = key.split(',').map(Number);
      const s = suitOf(r, c);
      if (s) cellSuits.set(key, s);
    }

    const visited = new Set();
    const groups = [];
    for (const key of allSet) {
      if (visited.has(key)) continue;
      const [sr, sc] = key.split(',').map(Number);
      const suitId = suitOf(sr, sc);
      const queue = [{ r: sr, c: sc }];
      visited.add(key);

      const groupCells = [];
      let hasHoriz = false;
      let hasVert = false;

      while (queue.length > 0) {
        const curr = queue.shift();
        const cKey = `${curr.r},${curr.c}`;
        groupCells.push(curr);
        if (horizSet.has(cKey)) hasHoriz = true;
        if (vertSet.has(cKey)) hasVert = true;

        const dirs = [[-1, 0], [1, 0], [0, -1], [0, 1]];
        for (const [dr, dc] of dirs) {
          const nr = curr.r + dr;
          const nc = curr.c + dc;
          const nKey = `${nr},${nc}`;
          if (allSet.has(nKey) && !visited.has(nKey) && (suitOf(nr, nc) === suitId || isWildAt(nr, nc) || isWildAt(curr.r, curr.c))) {
            visited.add(nKey);
            queue.push({ r: nr, c: nc });
          }
        }
      }

      groups.push({ suitId, cells: groupCells, hasHoriz, hasVert });
    }

    const cells = Array.from(allSet).map(k => {
      const [r, c] = k.split(',').map(Number);
      return { r, c };
    });

    return { cells, groups, cellSuits };
  }

  getCellFromEvent(e) {
    const rect = this.tileLayer.getBoundingClientRect();
    const relX = e.clientX - rect.left;
    const relY = e.clientY - rect.top;
    const c = Math.floor((relX / rect.width) * this.cols);
    const r = Math.floor((relY / rect.height) * this.rows);
    return this.isValidCell(r, c) ? { r, c } : null;
  }

  isValidCell(r, c) { return r >= 0 && r < this.rows && c >= 0 && c < this.cols; }
  isAdjacent(a, b) { return Math.abs(a.r - b.r) + Math.abs(a.c - b.c) === 1; }

  selectCell(r, c) {
    this.clearSelection();
    this.selectedCell = { r, c };
    const tile = this.grid[r][c];
    if (tile) {
      tile.el.classList.add('selected');
      this.sound.playSelect();
    }
  }

  clearSelection() {
    if (this.selectedCell) {
      const tile = this.grid[this.selectedCell.r]?.[this.selectedCell.c];
      if (tile) tile.el.classList.remove('selected');
      this.selectedCell = null;
    }
  }

  swapTilesInGrid(posA, posB) {
    const tileA = this.grid[posA.r][posA.c];
    const tileB = this.grid[posB.r][posB.c];

    this.grid[posA.r][posA.c] = tileB;
    this.grid[posB.r][posB.c] = tileA;

    this.updateTilePosition(tileB, posA.r, posA.c, false);
    this.updateTilePosition(tileA, posB.r, posB.c, false);
  }

  // 列リンク用：送り元列（上から下）→送り先列（上から下）を1本の長い列として
  // 落下・補充する。補充タイルは原則として送り元列の上から入る。
  applyChainGravity(sourceCol, targetCol, newTilesToDrop) {
    const seq = [];
    for (let r = 0; r < this.rows; r++) seq.push({ r, c: sourceCol });
    for (let r = 0; r < this.rows; r++) seq.push({ r, c: targetCol });

    let segmentEnd = seq.length - 1;
    while (segmentEnd >= 0) {
      const endCell = seq[segmentEnd];
      if (this.isBlockerCell(endCell.r, endCell.c)) {
        segmentEnd--;
        continue;
      }

      let segmentStart = segmentEnd;
      while (segmentStart - 1 >= 0) {
        const above = seq[segmentStart - 1];
        if (this.isBlockerCell(above.r, above.c) || this.hasFloorBelow(above.r, above.c)) break;
        segmentStart--;
      }

      let write = segmentEnd;
      for (let i = segmentEnd; i >= segmentStart; i--) {
        const cell = seq[i];
        if (this.grid[cell.r][cell.c] !== null) {
          if (write !== i) {
            const tile = this.grid[cell.r][cell.c];
            const dest = seq[write];
            this.grid[dest.r][dest.c] = tile;
            this.grid[cell.r][cell.c] = null;
            // 列をまたぐ移動はアニメーションせず、その場に現れる形にする
            this.updateTilePosition(tile, dest.r, dest.c, cell.c === dest.c);
          }
          write--;
        }
      }

      const first = seq[segmentStart];
      for (let i = write; i >= segmentStart; i--) {
        const cell = seq[i];
        const def = this.getRandomTileDef();
        // 送り先列側の補充マスはその場で出現させる（送り元列側は上から落とす）
        const spawnRow = cell.c === sourceCol ? first.r - (write - i + 1) - 0.3 : cell.r;
        const newTile = this.createTileObject(def, cell.r, cell.c, spawnRow);
        if (this.flipSuitId && def.id === this.flipSuitId) this.setTileFlip(newTile);
        this.grid[cell.r][cell.c] = newTile;
        newTilesToDrop.push({ tile: newTile, r: cell.r, c: cell.c });
      }

      segmentEnd = segmentStart - 1;
    }
  }

  async applyGravityAndRefill() {
    const newTilesToDrop = [];

    for (let c = 0; c < this.cols; c++) {
      // 列リンクの送り先列は送り元列のチェーン処理に任せる
      if (this.wrapTargetCols.has(c)) continue;
      if (this.columnLinks.has(c)) {
        this.applyChainGravity(c, this.columnLinks.get(c), newTilesToDrop);
        continue;
      }
      let segmentBottom = this.rows - 1;

      while (segmentBottom >= 0) {
        if (this.isBlockerCell(segmentBottom, c)) {
          segmentBottom--;
          continue;
        }

        let segmentTop = segmentBottom;
        while (segmentTop - 1 >= 0 && !this.isBlockerCell(segmentTop - 1, c) && !this.hasFloorBelow(segmentTop - 1, c)) {
          segmentTop--;
        }

        let writeRow = segmentBottom;
        for (let r = segmentBottom; r >= segmentTop; r--) {
          if (this.grid[r][c] !== null) {
            if (writeRow !== r) {
              const tile = this.grid[r][c];
              this.grid[writeRow][c] = tile;
              this.grid[r][c] = null;
              this.updateTilePosition(tile, writeRow, c, true);
            }
            writeRow--;
          }
        }

        for (let r = writeRow; r >= segmentTop; r--) {
          const def = this.getRandomTileDef();
          const spawnRow = segmentTop - (writeRow - r + 1) - 0.3;
          const newTile = this.createTileObject(def, r, c, spawnRow);
          // 変転ステージでは、対象スートのタイルはすべて変転タイルになる
          if (this.flipSuitId && def.id === this.flipSuitId) this.setTileFlip(newTile);
          this.grid[r][c] = newTile;
          newTilesToDrop.push({ tile: newTile, r, c });
        }

        segmentBottom = segmentTop - 1;
      }
    }

    if (newTilesToDrop.length > 0) {
      await this.sleep(25);
      for (const item of newTilesToDrop) {
        this.updateTilePosition(item.tile, item.r, item.c, true);
      }
    }

    this.sound.playDrop();
    await this.sleep(this.config.timingsMs.fall);
  }

  findValidMove() {
    for (let r = 0; r < this.rows; r++) {
      for (let c = 0; c < this.cols; c++) {
        const curr = this.grid[r][c];
        if (!curr || curr.isCrate || curr.isFrozen || (curr.isFlip && curr.flipForm === 'block')) continue;

        if (curr.isToken) {
          // クラウン自体はマッチしないが、相手タイルがマッチするなら有効な手
          if (c + 1 < this.cols && !this.hasPartitionBetween({ r, c }, { r, c: c + 1 }) && this.wouldMatchAfterSwap({ r, c }, { r, c: c + 1 })) return [{ r, c }, { r, c: c + 1 }];
          if (r + 1 < this.rows && !this.hasPartitionBetween({ r, c }, { r: r + 1, c }) && this.wouldMatchAfterSwap({ r, c }, { r: r + 1, c })) return [{ r, c }, { r: r + 1, c }];
          continue;
        }

        if (curr.specialId) {
          if (c + 1 < this.cols && !this.isCrateCell(r, c + 1) && !this.isHoleCell(r, c + 1) && !this.isFrozenCell(r, c + 1) && !this.isFlipBlockCell(r, c + 1) && !this.hasPartitionBetween({ r, c }, { r, c: c + 1 })) return [{ r, c }, { r, c: c + 1 }];
          if (c - 1 >= 0 && !this.isCrateCell(r, c - 1) && !this.isHoleCell(r, c - 1) && !this.isFrozenCell(r, c - 1) && !this.isFlipBlockCell(r, c - 1) && !this.hasPartitionBetween({ r, c }, { r, c: c - 1 })) return [{ r, c }, { r, c: c - 1 }];
          if (r + 1 < this.rows && !this.isCrateCell(r + 1, c) && !this.isHoleCell(r + 1, c) && !this.isFrozenCell(r + 1, c) && !this.isFlipBlockCell(r + 1, c) && !this.hasPartitionBetween({ r, c }, { r: r + 1, c })) return [{ r, c }, { r: r + 1, c }];
          if (r - 1 >= 0 && !this.isCrateCell(r - 1, c) && !this.isHoleCell(r - 1, c) && !this.isFrozenCell(r - 1, c) && !this.isFlipBlockCell(r - 1, c) && !this.hasPartitionBetween({ r, c }, { r: r - 1, c })) return [{ r, c }, { r: r - 1, c }];
        }

        if (c + 1 < this.cols && !this.isCrateCell(r, c + 1) && !this.isHoleCell(r, c + 1) && !this.hasPartitionBetween({ r, c }, { r, c: c + 1 }) && this.wouldMatchAfterSwap({ r, c }, { r, c: c + 1 })) {
          return [{ r, c }, { r, c: c + 1 }];
        }
        if (r + 1 < this.rows && !this.isCrateCell(r + 1, c) && !this.isHoleCell(r + 1, c) && !this.hasPartitionBetween({ r, c }, { r: r + 1, c }) && this.wouldMatchAfterSwap({ r, c }, { r: r + 1, c })) {
          return [{ r, c }, { r: r + 1, c }];
        }
      }
    }
    return null;
  }

  wouldMatchAfterSwap(posA, posB) {
    const tempA = this.grid[posA.r][posA.c];
    const tempB = this.grid[posB.r][posB.c];
    if (!tempA || !tempB || tempA.isCrate || tempB.isCrate || tempA.isFrozen || tempB.isFrozen || this.isFlipBlockCell(posA.r, posA.c) || this.isFlipBlockCell(posB.r, posB.c) || tempA.def.id === tempB.def.id) return false;
    this.grid[posA.r][posA.c] = tempB;
    this.grid[posB.r][posB.c] = tempA;
    const hasMatch = this.findAllMatches().cells.length > 0;
    this.grid[posA.r][posA.c] = tempA;
    this.grid[posB.r][posB.c] = tempB;
    return hasMatch;
  }

  // 詰み盤面の自動判定：有効な手がなければ自動でシャッフルする
  async ensurePlayableBoard() {
    if (this.findValidMove()) return false;
    await this.shuffleBoard();
    return true;
  }

  async shuffleBoard() {
    this.showOverlay('SHUFFLE!', '有効な手がなくなったためカードをシャッフルします');
    await this.sleep(950);

    // 木箱とクラウンは動かさない（クラウンの落下進捗を保つため）
    const movableCoords = [];
    for (let r = 0; r < this.rows; r++) {
      for (let c = 0; c < this.cols; c++) {
        if (this.grid[r][c] && !this.grid[r][c].isCrate && !this.grid[r][c].isToken && !this.grid[r][c].isFrozen && !this.isFlipBlockCell(r, c)) {
          movableCoords.push({ r, c });
        }
      }
    }
    let movableTiles = movableCoords.map(pos => this.grid[pos.r][pos.c]);

    const isPlayable = () => this.findAllMatches().cells.length === 0 && Boolean(this.findValidMove());
    const shuffleOnce = () => {
      for (let i = movableTiles.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [movableTiles[i], movableTiles[j]] = [movableTiles[j], movableTiles[i]];
      }
      movableCoords.forEach((pos, idx) => {
        this.grid[pos.r][pos.c] = movableTiles[idx];
      });
    };

    // まず並べ替えで解を探し、見つからなければタイル自体を
    // 引き直して（スペシャルは保持）必ず手がある盤面にする
    let rerolls = 0;
    while (!isPlayable() && rerolls <= 10) {
      for (let i = 0; i < 50 && !isPlayable(); i++) shuffleOnce();
      if (isPlayable()) break;

      rerolls++;
      movableTiles = movableCoords.map(pos => {
        const old = this.grid[pos.r][pos.c];
        const specialId = old?.specialId || null;
        const wasChanger = Boolean(old?.isChanger);
        const wasFlip = Boolean(old?.isFlip);
        if (old) old.el.remove();
        const fresh = this.createTileObject(this.getRandomTileDef(), pos.r, pos.c, pos.r, specialId);
        if (wasChanger && !specialId) this.setTileChanger(fresh);
        if (wasFlip && !specialId) this.setTileFlip(fresh);
        if (this.flipSuitId && !specialId && !fresh.isFlip && fresh.def.id === this.flipSuitId) this.setTileFlip(fresh);
        this.grid[pos.r][pos.c] = fresh;
        return fresh;
      });
    }

    for (const pos of movableCoords) {
      this.updateTilePosition(this.grid[pos.r][pos.c], pos.r, pos.c, false);
    }

    this.hideOverlay();
    if (typeof this.saveGame === 'function') this.saveGame();
    await this.sleep(300);
  }

  spawnSparkles(r, c) {
    const cellSpan = 100 / this.cols;
    const centerX = (c + 0.5) * cellSpan;
    const centerY = (r + 0.5) * cellSpan;

    for (let i = 0; i < 6; i++) {
      const p = document.createElement('div');
      p.className = 'sparkle-particle';
      p.style.left = `${centerX}%`;
      p.style.top = `${centerY}%`;
      const angle = (Math.PI * 2 * i) / 6 + Math.random() * 0.4;
      const dist = 18 + Math.random() * 18;
      p.style.setProperty('--tx', `${Math.cos(angle) * dist}px`);
      p.style.setProperty('--ty', `${Math.sin(angle) * dist}px`);
      this.fxLayer.appendChild(p);
      setTimeout(() => p.remove(), 580);
    }
  }

  spawnFloatingScore(r, c, points, combo) {
    const cellSpan = 100 / this.cols;
    const el = document.createElement('div');
    el.className = 'floating-score';
    el.style.left = `${(c + 0.5) * cellSpan}%`;
    el.style.top = `${(r + 0.5) * cellSpan}%`;
    el.textContent = combo > 1 ? `+${points} (${combo} CHAIN!)` : `+${points}`;
    this.fxLayer.appendChild(el);
    setTimeout(() => el.remove(), 880);
  }

  updateHUD(animateCombo = false) {
    this.hudScore.textContent = this.score.toLocaleString();
    this.hudModeLabel.textContent = 'MOVES';
    this.hudMoves.textContent = this.moves;
    this.hudCombo.textContent = `x${Math.max(1, this.combo)}`;

    if (animateCombo && this.combo > 1) {
      this.hudCombo.classList.remove('combo-active');
      void this.hudCombo.offsetWidth;
      this.hudCombo.classList.add('combo-active');
    } else {
      this.hudCombo.classList.remove('combo-active');
    }
  }

  showOverlay(title, sub) {
    this.overlayTitle.textContent = title;
    this.overlaySub.textContent = sub;
    this.overlay.classList.add('active');
  }

  hideOverlay() {
    this.overlay.classList.remove('active');
  }

  sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}