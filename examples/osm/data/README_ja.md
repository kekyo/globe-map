# OSMデモの標高データ

デモの地形には、世界各地の標高を収めたTerrain Tilesを使う。Terrarium形式のPNGに記録された標高をメートル単位で読み、デモの基準球面からの高さとして描く。地表をクリックすると、その地点の高さを確認できる。[配布元（AWS Open Data）](https://registry.opendata.aws/terrain-tiles/)・[データの出典と利用条件](https://github.com/tilezen/joerd/blob/master/docs/attribution.md)

「Mountain view」で山を選ぶと「Show terrain」がオンになり、山頂を見渡せる位置に移動する。そのまま地図を動かすと、新しい表示範囲に応じてズーム8までの標高タイルを読み込む。同梱のタイルはデモから、それ以外はAWSから取得する。

地形を表示しているときは、地図の右下にある「Mapzen terrain · credits」を開くと、標高データの配布元と各地域の提供者を確認できる。

`terrarium/` には富士山、キリマンジャロ、マッターホルン、アコンカグアの周辺を覆うズーム8のPNGを6枚同梱した。ファイル名の3つの数値は、左からズーム、タイルの列、行を表す。たとえば `8-226-101.png` は富士山付近の[配布元のタイル](https://s3.amazonaws.com/elevation-tiles-prod/terrarium/8/226/101.png)をそのまま保存したもの。6枚の合計は584,469バイトである。
