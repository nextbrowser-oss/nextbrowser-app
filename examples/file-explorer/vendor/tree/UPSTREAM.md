# FractalUI Tree

Adapted from [0nliner/fractalUI Tree](https://github.com/0nliner/fractalUI/blob/5935885bc43e245b5cf11c17288b5908d53d87ba/packages/primitives/src/Tree/Tree.tsx), revision `5935885bc43e245b5cf11c17288b5908d53d87ba`, under the included [MIT license](LICENSE).

The mini app vendors the [Nextbrowser adaptation at 4f0731c](https://github.com/nextbrowser-oss/nextbrowser-app/tree/4f0731ca6135c60a1ec67352d4eb1f440bb038b8/src/shared/ui/tree). Its builder embeds the MIT license in the packaged HTML.

Nextbrowser supplies controlled search, accessible labels and levels, scoped F2, a drop validator and palette-aware CSS. The mini app localizes control labels, focuses and selects the inline rename input, and opts into dragging search results. The caller resolves all moves against stable IDs in the full tree and owns persistence and undo history.
