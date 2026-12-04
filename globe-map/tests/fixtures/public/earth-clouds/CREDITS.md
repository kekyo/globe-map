# Earth Clouds

[Solar System Scope](https://www.solarsystemscope.com/textures/)のEarth Cloudsを[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)に基づいて利用しています。

8192×4096の原本の解像度を保ち、正距円筒図法の画像を256pxタイルへ分割しました。下位階層は原本から直接Lanczos3で縮小し、全5階層で合計682枚です。原本の明るさを不透明度に変換し、RGBを白にそろえて可逆WebPとして保存しています。下位階層は、明るさを不透明度の値として縮小しています。色用のガンマ補正は掛けず、完全透明な画素も白色RGBを保持します。黒は透明、白は不透明となります。この雲の配置は固定で、現在の気象情報ではありません。縮小時には経度方向を周期的につなぎ、極側は端の画素を延長しました。再投影は行っていません。

原本の取得先は[8K Earth Clouds](https://www.solarsystemscope.com/textures/download/8k_earth_clouds.jpg)です。取得日時は2026-10-16T00:21:17.379Z、原本のSHA-256は`c792eca228989d36ebb45d3ea6ff1198be5e21a25d70d2fbcb2124ffd14ba7f5`です。タイルごとのハッシュと生成条件は同梱のmanifest.jsonに記録しています。

再生成はリポジトリで`npm run generate:earth -w chronical-decade`を実行します。保存した原本を使うため、再取得は不要です。

This image is adapted from [Earth Clouds by Solar System Scope](https://www.solarsystemscope.com/textures/), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The five levels preserve the original 8192×4096 resolution, with lower levels downsampled directly from the original using Lanczos3, and are split into a total of 682 equirectangular 256px tiles. The image was converted from brightness to alpha with white RGB at native resolution and stored as lossless WebP. Lower levels were resampled as coverage without colour gamma correction. Fully transparent pixels also retain white RGB. Black is transparent and white is opaque. This is a static cloud texture, not current weather data. Longitude wraps and latitude clamps during resampling. No reprojection was applied. The accompanying manifest records the source, acquisition date, original checksum, processing settings and tile checksums. Run `npm run generate:earth -w chronical-decade` in the repository to rebuild from the preserved original without downloading it again.
