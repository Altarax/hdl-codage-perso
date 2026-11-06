# Consignes du dépôt

- Après toute modification de l’extension, incrémenter la version dans `package.json` et `package-lock.json`.
- Compiler le code et générer le VSIX correspondant à cette version.
- Inclure le VSIX généré à la racine du projet dans le dépôt. Comme les fichiers `*.vsix` sont ignorés, l’ajouter explicitement avec `git add -f`.
- Pousser ensemble les modifications du code et le VSIX sur la branche `main` du remote `origin`.
