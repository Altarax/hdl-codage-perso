# Consignes du dépôt

- Après toute modification de l’extension, incrémenter la version dans `package.json` et `package-lock.json`.
- Compiler le code et générer le VSIX correspondant à cette version.
- Garder seulement le VSIX de la version courante à la racine ; déplacer les anciennes versions dans `archives/vsix/`.
- Inclure le VSIX courant et les archives dans le dépôt. Comme les fichiers `*.vsix` sont ignorés, les ajouter explicitement avec `git add -f`.
- Pousser ensemble les modifications du code et le VSIX sur la branche `main` du remote `origin`.
