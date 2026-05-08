# 開発再開メモ

ブラウザ上で動く PC-9800 風 BASIC エミュレータ。次回着手時に思い出すべきこと。

## ファイル構成

| ファイル | 役割 |
|---|---|
| `index-pc20.html` | UI 全体。ツールバー、画面 (`<div id="screen">` 内に canvas + textScreen)、ソフトキーボード、CSS、ビューカウンタ。`<script src="basic-emu.js">` を読み込む |
| `basic-emu.js` | エミュレータ本体。約 2900 行。BASIC パーサ、3D 描画、サンプルプログラム (`sampleFiles` 辞書)、emacs 風エディタ、デバッガ、localStorage 連携 |
| `README.md` | ほぼ空 |

実行方法: `index-pc20.html` をブラウザで直接開く(サーバ不要)。

## 直近のコミット (`7b57277`)

ソフトキーボード追加 + flight.bas (フライトシミュレータ) を大幅拡張。

## 最近の追加 (未コミット、2026-05-08)

- **glass.bas を書き換え**: 旧版 (直交投影 + X/Y/Z 三軸タンブリング、`WAIT 1`) → 遠近投影 + Y 軸スピン + 俯瞰角 P=0.6 + `WAIT 0.05`。プロファイル (8 点ワイングラス形状) は流用。緯線 MAGENTA、経線 CYAN。
- **rescue.bas を新規追加**: ドローンによる SOS 救助シミュレーション (lecture.site44.com/index-ro03.html の「🆘 救助」モードを BASIC ワイヤーフレーム化)。`flight.bas` の直後 (sampleFiles 内) に挿入、force-refresh も追加、ツールバーに `run "rescue.bas"` ボタンも追加 (`index-pc20.html`)。
- 上記 2 つは force-refresh ブロックに `localStorage.setItem(...)` 追記済みなのでリロードで既存ユーザにも反映。

### rescue.bas の構造

8 フェーズ × 240 フレーム周期 (≈ 12 秒)、`flight.bas` と同じ `*PROJ` 流儀。

| フェーズ | T 範囲 | 動作 |
|---|---|---|
| PH1 takeoff   | 0..30   | 基地 (0,0,0) → 上空 (0,H,0) |
| PH2 cruise    | 30..90  | (0,H,0) → (VX0,H,VZ0) 線形 |
| PH3 descend   | 90..105 | (VX0, H→1, VZ0) |
| PH4 hover     | 105..120 | (VX0, 1, VZ0) ホバー、遭難者 VPY: 0→1 で乗り込み |
| PH5 ascend    | 120..135 | (VX0, 1→H, VZ0) |
| PH6 return    | 135..195 | (VX0,H,VZ0) → (0,H,0) |
| PH7 land      | 195..225 | (0, H→0, 0) |
| PH8 done      | 225..240 | 基地で待機 |

- 遭難者位置: T<105 で固定 (VX0,0,VZ0)、105≤T<120 で VPY 上昇、T≥120 で `VPX=DPX, VPY=DPY-0.7, VPZ=DPZ` (ドローンに 0.7m 下に吊り下げ)
- 着陸時に `IF VPY < 0 THEN VPY = 0` で接地クランプ
- ドローン形状: 中心から 4 本のアーム (X 形)、各先端に深度比例半径のローター円
- 遭難者形状: 体線 + 円形の頭 (深度比例) + 両腕、`VAR = 0.5 + 0.4*SIN(T*0.5)` で振る

### カメラ・焦点距離のチューニング (rescue.bas で学んだこと)

最初は `CZ=-12, CY=5, focal=200` で書いたら画面中央に小さく表示されてしまった。ユーザから「全体を拡大」要求 → 以下に調整:

- `CZ=-12 → -6` (近づける、より強い遠近感)
- `CY=5 → 2.5` (俯瞰角を浅く、Y 方向の有効範囲増)
- `focal=200 → 300` (画面サイズ 1.5 倍)
- `H=4 → 5` (飛行高度を上げて Y 方向のスケール感増)
- 地面グリッド X 範囲 `±7 → ±5` (focal 拡大に合わせて画面端のはみ出し回避)
- ローター半径は `60/(DPZ-CZ)` のまま (focal 拡大と相殺、世界半径 0.2 維持)
- 頭円は固定 5px → `HR = 75/(VPZ-CZ)` に変更 (奥行き比例)

**経験則**: 焦点距離を上げたら地面グリッドの X 範囲を縮めること、固定 px の CIRCLE は焦点距離変更時に世界半径が変わってしまうので奥行き比例式 (`f * world_r / depth`) に変える。

### 拡張・変更時のチェックリスト

1. `sampleFiles` の所定位置に追加 (`basic-emu.js` 内)
2. force-refresh ブロックに `localStorage.setItem('xxx.bas', JSON.stringify(sampleFiles['xxx.bas']))` 追記 (`basic-emu.js` 末尾近く)
3. ツールバーボタンを `index-pc20.html` に追加 (任意だが既存サンプルと揃う)
4. ブラウザはハードリロード (Ctrl+Shift+R) 必須 — 普通のリロードだと `basic-emu.js` がキャッシュから読まれて反映されない

## ファイル名・コマンド規約 (2026-05-08 追加)

- **FILES コマンド**: `.bas` 拡張子のファイルのみ表示 (`basic-emu.js:1062`)。`__` で始まるシステムキー (ビューカウンタ等) は引き続き除外。
- **LOAD / SAVE コマンド**: 拡張子省略時は `.bas` を自動付加 (`basic-emu.js:399` の `ensureBasExt` ヘルパ)。
  - `save "test"` → `test.bas` で保存
  - `load "rescue"` → `rescue.bas` を読み込み
  - 大文字 `.BAS` も `toLowerCase().endsWith('.bas')` で誤判定なし
- **RUN コマンド**: 内部で `loadProgram` を呼ぶので自動的に `.bas` 補完が効く (例: `run "flight"` でも OK)

## サンプルプログラム

`basic-emu.js` 内の `sampleFiles` (≈ 1900 行付近〜) に JSON 化された BASIC プログラムが並ぶ。

```js
'flight.bas': [
    { number: 10, content: 'CLS 3' },
    ...
]
```

末尾のループ (`for ([name, prog] of Object.entries(sampleFiles))`) で、localStorage に存在しない場合のみ初期登録。**改修して既存ユーザーに反映したい場合**は、ループ後の "Force-refresh" ブロックに `localStorage.setItem('xxx.bas', JSON.stringify(sampleFiles['xxx.bas']))` を追記する(他のサンプルが既にそうなっている)。

ツールバーボタンは `index-pc20.html` 側で `<button onclick="insertAndRun('run &quot;xxx.bas&quot;')">` として個別に追加する。

## BASIC 方言の重要な制約 (.bas を書く時に必須)

これらは実装ソースから読み取れるが、毎回確認するのは面倒なのでまとめておく。

- **論理演算子なし**: `IF A=1 AND B=2` は使えない。`IF A=1 THEN IF B=2 THEN ...` でネストする(パーサが非貪欲なので動く)
- **文字列変数なし**: `A$` 不可
- **マルチステートメント不可**: 1 行 1 文。`:` で繋げない
- **コメント不可**: REM もアポストロフィも非対応
- **配列**: `DIM A(N)` で 0..N の N+1 個。`A(I) = expr` で書き込み可
- **ラベル**: `*NAME` を独立行で書く。`GOTO *NAME` / `GOSUB *NAME`
- **行番号**: 整数昇順。重複不可。実行時に number でソートされる
- **MOD**: 乗除と同優先。`(K + 1) MOD 6` のように括弧推奨
- **単項マイナス**: OK (`X = -PHI` で動く)
- **使える関数**: SIN, COS, TAN, SQR, INT, ABS, RND, EXP, LOG, SGN
- **WAIT は非同期**: `setTimeout` で再開する仕組み。Ctrl+C 中断対応のため
- **色名**: WHITE, YELLOW, CYAN, GREEN, MAGENTA, RED, BLUE, LIME など (CSS 色名がそのまま `ctx.strokeStyle`)
- **LINE 構文**: `LINE (x1,y1)-(x2,y2),COLOR` または単点 `LINE (x,y),COLOR` (2x2 px の塗り)。座標は式で OK、空白も OK
- **CIRCLE**: `CIRCLE (x,y),r,COLOR`

## ソフトキーボード (HTML 側)

- ツールバーに「Soft Keyboard」トグルボタン
- 各キーは `data-key="..."` 属性。クリック時に `softKey()` が `KeyboardEvent` を `document.dispatchEvent`
- 既存の `handleKeyDown` がそれを通常のキー入力として処理する(`basic-emu.js` 側は変更なし)
- mousedown / touchstart で開始、400ms 後に 40ms 間隔の auto-repeat
- Caps はトグルで英字表示を大文字小文字切替

## flight.bas の構造 (sampleFiles 内)

3D ワイヤーフレームの離陸→旋回→帰還→着陸シーケンス。

### 状態変数

- `CX, CY, CZ`: カメラ位置
- `HD`: yaw 角(rad)
- `CHD = COS(HD), SHD = SIN(HD)`: 毎フレーム計算
- `BA`: バンク角(オービット中 -0.3、それ以外 0)。`CBA = COS(BA), SBA = SIN(BA)`
- `T`: フレームカウンタ

### `*PROJ` サブルーチン (行 2000〜)

入力: `WX, WY, WZ` (ワールド座標)、`CX, CY, CZ, HD, CHD, SHD` (カメラ状態)
出力: `SX, SY` (画面座標)、`OK` (1 = 前方、0 = 後方/カリング)

```
DX = WX - CX
DY = WY - CY
DZ = WZ - CZ
LX = DX * CHD - DZ * SHD
LZ = DX * SHD + DZ * CHD
LY = DY
OK = 1
IF LZ < 0.5 THEN OK = 0
IF OK = 0 THEN RETURN
SX = 320 + 200 * LX / LZ
SY = 200 - 200 * LY / LZ
```

### フェーズ (T フレーム単位、20 fps)

| フェーズ | 範囲 | 動作 |
|---|---|---|
| 1. Takeoff | 0..70 | CY: 0→8、CZ: -10→15 (≈18°上昇) |
| 2. Approach | 70..130 | 巡航 CY=8、CZ: 15→17 |
| 3. Orbit | 130..330 | タワー (0,0,25) を半径 8 で 1 周。HD = 2π - PHI で常にタワーを正面に。BA=-0.3 でバンク |
| 4. Turn around | 330..380 | 位置固定でヨー 0→π。BA=-0.3 |
| 5. Return | 380..440 | 復路 CZ: 17→15 |
| 6. Landing | 440..560 | CY: 8→0、CZ: 15→-10 (≈18°降下) |
| 7. Done | 560+ | "FLIGHT COMPLETE" 表示 |

### 描画される世界座標オブジェクト

- **タワー**: 1.5×1.5×12 立方体、中心 (0, *, 25)、8 頂点を `TVX/TVY/TVZ` 配列に事前計算
- **ヘキサゴンリング**: タワー基部を半径 3 で囲む地面の 6 角形 (MAGENTA)
- **滑走路センターダッシュ**: 12 個の白い 8px 横棒、世界 Z=-12〜21 の地面に
- **滑走路両脇縦線**: 12 点の左右レール (X=±1) を隣接区間でつないで描画 (片端でもカメラを跨ぐ区間は自動スキップされる)
- **マーカー柱 (緑)**: 4 本、`PA(8)` 配列に X/Z を格納 (X 4 個、Z 4 個)
- **星**: 6 個、ループで角度計算 (距離 50、高さ 12)
- **地平線**: バンク角で傾く yellow ライン
- **HUD 十字**: バンク角で回転する red `+`

### IF ネストのパターン (頻出)

可視性チェック付き辺描画:
```
IF TVK(0) = 1 THEN IF TVK(1) = 1 THEN LINE (TPX(0),TPY(0))-(TPX(1),TPY(1)),CYAN
```
非貪欲マッチで、外 IF が真のときに `executeStatement(action)` で内 IF を再帰評価する。

## デバッグ・テストの勘所

- ブラウザのリロードで `localStorage` のサンプルプログラムが (force-refresh されているものは) 上書きされる
- `flight.bas` などを変えたら、`localStorage.setItem('flight.bas', ...)` の force-refresh 行があることを確認
- `Ctrl+C` で実行中プログラムを中断
- `clear` コマンドで localStorage を全消去できる(あったかどうか要確認、`HELP` で見て)
- BASIC のエラーは画面下に赤系で出る(あるいは `Error: ...`)
- フレーム間隔 `WAIT 0.05` は目安、実際はインタプリタ速度で律速されることが多い

## 次にありそうなタスク

(ユーザの傾向から推測)
- flight.bas のさらなる視覚調整(雲、もっと多くの建物、夜景など)
- 別のグラフィックデモ追加
- ソフトキーボードのレイアウト調整
- HELP テキストの内容更新

## 関連 Git

- リモート: `github.com:yaskodama/basic-emulator.git`
- ブランチ: `main`
- 直近: `7b57277 Add soft keyboard, flight simulator, and view enhancements`
