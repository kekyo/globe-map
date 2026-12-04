# Earth Day Map

[Solar System Scope](https://www.solarsystemscope.com/textures/)のEarth Day Mapを[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)に基づいて利用しています。

8192×4096の原本の解像度を保ち、正距円筒図法の画像を256pxタイルへ分割しました。下位階層は原本から直接Lanczos3で縮小し、全5階層で合計682枚です。最大階層では原本を復号したsRGB画素をそのまま保存しています。下位階層はリニアRGBで縮小してsRGBへ戻し、すべて可逆WebPとして保存しています。縮小時には経度方向を周期的につなぎ、極側は端の画素を延長しました。再投影は行っていません。

原本の取得先は[8K Earth Day Map](https://www.solarsystemscope.com/textures/download/8k_earth_daymap.jpg)です。取得日時は2026-10-16T00:21:13.437Z、原本のSHA-256は`88ab060b6e7d241cfc590c69f528fab2b3247b738d40124cb590999a6fe44abc`です。タイルごとのハッシュと生成条件は同梱のmanifest.jsonに記録しています。

再生成はリポジトリで`npm run generate:earth -w chronical-decade`を実行します。保存した原本を使うため、再取得は不要です。

This image is adapted from [Earth Day Map by Solar System Scope](https://www.solarsystemscope.com/textures/), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The five levels preserve the original 8192×4096 resolution, with lower levels downsampled directly from the original using Lanczos3, and are split into a total of 682 equirectangular 256px tiles. The image was stored as lossless WebP with the decoded sRGB pixels unchanged at native resolution. Lower levels were resampled in linear RGB and converted back to sRGB. Longitude wraps and latitude clamps during resampling. No reprojection was applied. The accompanying manifest records the source, acquisition date, original checksum, processing settings and tile checksums. Run `npm run generate:earth -w chronical-decade` in the repository to rebuild from the preserved original without downloading it again.
