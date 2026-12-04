# MVT性能計測用のEGM96格子

`egm96-1deg.json` は米国国家地理空間情報局（NGA）のEGM96ジオイド高を収めた世界格子である。名古屋駅周辺のMVT描画を繰り返し計測する際に使う。

原データはPROJが配布する `us_nga_egm96_15.tif` で、配布元は利用条件をパブリックドメインと明記している。原格子の値はWGS84楕円体からジオイドまでの高さをメートルで表す。[原データ（GeoTIFF）](https://cdn.proj.org/us_nga_egm96_15.tif)・[出典と利用条件](https://github.com/OSGeo/PROJ-data/blob/master/us_nga/us_nga_README.txt)

原格子は西経180度・北緯90度を起点に東へ0.25度、南へ0.25度の間隔で並ぶ。1,440列×721行の第1バンドから縦横ともに4点ごとの値を取り出し、メートル単位で小数第2位に丸めた。東経180度に西端の列を複写し、361列×181行を北から順に `chronical-elevation-grid` バージョン1のJSONに格納した。境界に節点があり、格子外の余白はない。計測ではジオイド高を基準球面からの高さとして使うため、`verticalReference` は `sphere` とした。

変換元のSHA-256は `db493027562c9b004d7220fa881f5603adada4e1c5029b933fa7de4547b0e78d`、JSONのSHA-256は `914f861724949acbf358f192a462dc9b8f643255c62f3ef7e099c600bae7a2a4` である。
