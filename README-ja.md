[English](README.md)

# diff.snkisk.com

diff.snkisk.comは、大容量のテキストファイルを比較・マージするWebアプリの企画です。再利用できるRust製の差分エンジンを中核に据えます。

初回リリースでは、大容量の入力を扱い、元の文章を欠落なく保持することを重視します。現在は端末内で比較を行う [Webアプリ](web/README.md) を開発しています。再現手順は [Rustネイティブ版の差分試作](crates/diff-engine/README.md) を参照してください。
