# VHDL Codage Perso

Extension personnelle VS Code pour explorer le fichier VHDL actif (`.vhd` / `.vhdl`).

## Accéder aux vues

1. Ouvrir un fichier VHDL contenant une architecture dans VS Code.
2. Cliquer sur le bouton **circuit imprimé** dans la barre supérieure de l’éditeur, à droite des onglets. Son intitulé est **VHDL Codage Perso: Ouvrir l’explorateur**. Le panneau s’ouvre directement à côté du code.
3. Utiliser les onglets **Connexions**, **FSM**, **Hiérarchie** et **Ports et signaux**. Le menu **Vues** permet de cocher les vues disponibles et de choisir leur disposition.

Les choix sont mémorisés par espace de travail. La palette de commandes propose aussi **VHDL Codage Perso: Ouvrir l’explorateur**, et un bouton **VHDL** apparaît dans la barre d’état d’un fichier VHDL. Aucune fenêtre de paramétrage ne précède l’ouverture.

Pour une première prise en main, lancer **VHDL Codage Perso: Ouvrir l’exemple interactif** dans la palette. L’exemple contient un contrôleur à trois états et une instance raccordée par `port map`.

## Navigation et disposition

L’interface s’ouvre par défaut avec les vues côte à côte, avec le fichier et l’architecture en haut. Ce nouveau défaut s’applique aussi au premier chargement après la mise à jour depuis 0.7.0 ; les changements de disposition faits ensuite restent mémorisés. Les graphes sont affichés sur une surface continue ; les connexions gardent leurs blocs rectangulaires, avec le générateur en vert et le port sélectionné en bleu. Le filtre des dossiers reste au-dessus d’**Origine du signal**.

- **Vues → Une vue à la fois** : un onglet occupe la zone disponible.
- **Vues → Vues côte à côte** (par défaut) : les vues cochées sont visibles ensemble lorsque le panneau mesure au moins 960 px de large. Avec deux vues, glisser la séparation centrale pour régler leurs largeurs ; les flèches gauche/droite fonctionnent aussi au clavier sur cette séparation. **Agrandir** revient à une vue unique.
- Dans un panneau étroit, les onglets donnent accès à chaque vue ; la disposition partagée est conservée pour le retour à une largeur suffisante.
- La disposition, l’onglet actif et la largeur de séparation sont mémorisés par espace de travail. Changer d’onglet ou de disposition ne relance aucune analyse.
- Le menu **⋯ Options** regroupe l’inclusion des fichiers générés et l’actualisation des connexions.

## Panneaux

- **Connexions** : sélectionner le port dont on veut retrouver l’origine. La recherche du projet démarre automatiquement si cette case est cochée. Le graphe affiche **un trajet de sa source jusqu’à ce port**, sans les autres consommateurs de l’horloge ou du signal. Cliquer sur un nœud ouvre sa déclaration ou son code de génération ; cliquer sur une liaison ouvre son raccordement.
- **FSM** : lecture des processus à un, deux ou trois blocs, regroupement du registre d’état et de l’état suivant, `case`, `if/elsif/else` imbriqués, choix multiples, `when others`, affectations conditionnelles et `with … select`. Les types énumérés et les encodages par constantes, entiers ou littéraux binaires simples sont reconnus. Les processus de décodage des sorties ne remplacent plus les transitions de la machine. Les affectations successives gardent leur priorité ; les maintiens d’état et les conditions extérieures reconnues sont conservés.
- **Hiérarchie** : instances du fichier actif. Quand **Connexions** est cochée, la recherche automatique affiche aussi **Instancié dans** (parents), les fichiers contenant les architectures et les sous-instances résolues. **Ouvrir l’entité** rejoint la définition ; le nom de l’instance rejoint son instanciation. Les descendants sont calculés seulement si la vue Hiérarchie est cochée.
- **Ports et signaux** : filtre par nom ou type, sens des ports et lien vers la déclaration. Double-cliquer sur la ligne d’un port ou d’un signal ouvre ses connexions et ramène la vue sur le graphe. Le bouton du nom reste activable avec Entrée ou Espace ; le lien de ligne de code ouvre la déclaration.

Survoler un signal, une constante ou un port dans le code affiche son type, le sens du port, sa valeur initiale et les affectations ou raccordements locaux détectés. Les constantes reconnues dans `commons/package/` affichent aussi leur valeur et leur emplacement.

Un soulignement ondulé d’avertissement indique les ports ou signaux sans référence dans l’architecture courante. Les ports sont vérifiés sur toutes les architectures de leur entité dans le fichier. Les commentaires et chaînes ne comptent pas comme des utilisations. Dans l’explorateur de fichiers de VS Code, un fichier VHDL analysé contenant un port ou un signal inutilisé apparaît aussi en jaune ; la couleur se met à jour à l’ouverture et à la modification du fichier.

Dans le code VHDL, double-cliquer sur le nom d’un port ou d’un signal reconnu met à jour ses connexions si l’explorateur est déjà ouvert. La sélection est résolue dans l’architecture du fichier actif, y compris dans la déclaration de ses ports. VS Code transmet une sélection complète à la souris : sélectionner exactement le même identifiant par glisser peut donc également déclencher cette action. Les commentaires, chaînes, sélections au clavier et déplacements simples du curseur ne déclenchent pas cette action.

Pour ouvrir l’explorateur depuis l’éditeur avec un signal précis, placer le curseur sur son nom ou le sélectionner puis utiliser **Ctrl+Alt+V**. VS Code ne transmet pas aux extensions le modificateur Ctrl ni le nombre de clics d’un geste souris ; un raccourci clavier fournit donc l’action d’ouverture depuis le code.

Dans Connexions, cliquer sur un bloc ou une liaison ouvre le code correspondant. Dans la FSM, cliquer sur un état sélectionne ses transitions ; cliquer sur une flèche sélectionne les conditions de cette liaison. Le panneau de sélection affiche les conditions complètes avec leurs liens vers le code. **Ouvrir le code**, un double clic sur l’état ou la flèche, ou une indication de ligne rejoint le code associé. **La molette seule fait défiler la page**, y compris lorsque le pointeur est au-dessus d’un graphe. **Ctrl + molette** zoome dans les zones Connexions et FSM autour du pointeur, sans zoomer toute l’interface. Les boutons `−`, `+` et `100 %` restent disponibles ; glisser sur le fond d’un graphe permet de le déplacer.

Le trajet se lit de la source vers le port sélectionné : verticalement dans une zone étroite, horizontalement quand la largeur le permet. Le vert distingue la source et le bleu le port sélectionné. Le zoom commence à 100 % pour préserver la lisibilité. **Agrandir** utilise toute la largeur du panneau, **Cadrer** ajuste le trajet à la zone visible et **Port** recentre sur le port sélectionné. Les liaisons incertaines sont en pointillés et une origine partielle est indiquée explicitement.

Un port isolé accompagné de **Source amont non retrouvée** signifie qu’aucun parent n’a été retrouvé dans les dossiers cochés ; cela ne prouve pas que le port génère le signal. Une horloge produite uniquement dans un fichier `tb_*` ou `*_tb` reste hors du périmètre excluant les testbenches. Si un parent est connu mais son raccordement n’a pas été reconnu, le trajet est marqué partiel. Une FSM est recherchée dans l’architecture active : pour lire celle d’un sous-module, ouvrir sa définition depuis **Hiérarchie**. En l’absence de machine reconnue, le sélecteur vide et les outils de zoom inactifs sont masqués.

Le graphe FSM est conservé lorsque seule la sélection d’un signal change. Les conditions menant au même couple d’états partagent une flèche ; les repères T restent dans la table. Sélectionner un état met ses transitions en évidence et filtre explicitement la table sur cet état, avec le nombre de résultats et le total. Sélectionner une flèche affiche toutes ses conditions dans un panneau lisible, au-dessus du graphe, sans texte tronqué sur les liaisons. **Tout voir** ou Échap rétablit l’ensemble. Le survol et le focus permettent aussi d’examiner un état ou une liaison tant qu’aucune sélection n’est fixée.

### Espacement automatique des FSM

Les états sont ordonnés depuis le reset et répartis selon la largeur disponible. Les flèches suivent des couloirs horizontaux et verticaux avec des angles arrondis. Les retours et les boucles disposent de voies distinctes ; les points de raccordement sont espacés sur les états.

Le mode d’espacement renforcé s’applique au-delà de cinq états, de quatre liaisons sur un état, ou de 1,6 liaison distincte par état. Les dimensions des états tiennent compte des noms et du nombre de raccordements ; chaque voie supplémentaire agrandit son couloir. Le texte reste à une taille lisible et les FSM chargées gagnent de la hauteur dans la page. Le défilement normal permet donc de poursuivre le diagramme vers le bas. Des croisements entre liaisons peuvent rester nécessaires ; la sélection met une liaison en évidence sans modifier les transitions reconnues. Les détails de la règle sont dans `docs/FSM_LAYOUT.md`.

Le thème différencie le fond du diagramme, les états et la sélection, avec des liaisons plus contrastées. Le titre du signal ne répète plus son sens « entrée / sortie » ; cette information reste consultable dans Ports et signaux.

## Retrouver l’origine d’un port entre fichiers

1. Ouvrir le dossier du projet dans VS Code, puis le fichier VHDL concerné.
2. Ouvrir l’explorateur avec **Connexions** cochée, puis choisir le signal ou le port. La recherche est automatique et le fichier actif reste visible pendant le chargement.
3. Le trajet apparaît dans le graphe. Si plusieurs contextes ou définitions sont possibles, **Origine possible** permet de choisir un seul trajet à la fois. Les chemins des fichiers et les associations permettent de distinguer les candidats.
4. Déplier **Chemin dans le projet** pour lire les étapes du trajet et ouvrir chaque fichier. Cette section est repliable ; son état est conservé par la webview.
5. Décocher **Connexions** annule la recherche et empêche toute nouvelle recherche automatique. Recocher la case la relance. **Arrêter** suspend la recherche. **Options → Actualiser les connexions** permet de la reprendre ou de reconstruire le catalogue.

La recherche suit automatiquement le dossier maître du fichier actif : un fichier sous `modules/...` lance le catalogue dans tout `modules/`, et un fichier sous `testbench/...` le lance dans tout `testbench/`. Les fichiers `tb_*` et `*_tb` restent exclus de la recherche `modules/`; dans le contexte `testbench/`, ils sont inclus afin que les bancs de test puissent retrouver leurs propres modules. Le menu **Dossiers du projet** permet de suspendre la racine maître à la volée.

Les fichiers VHDL sous `commons/package/` à la racine du projet sont toujours ajoutés au contexte, indépendamment du dossier maître et de la case **Connexions**. Les types énumérés et constantes déclarés dans ces packages peuvent ainsi aider à interpréter les valeurs de l’architecture active. Cette racine est affichée comme toujours incluse dans le menu des dossiers.

Une modification de la racine maître annule la recherche en cours, retire les anciens chemins et relance le traçage dans cette racine. Les fichiers hors de `modules/`, `testbench/` et `commons/package/` ne sont pas ajoutés au catalogue, aux parents ou aux définitions de la hiérarchie. Si l’éditeur actif n’est pas sous `modules/` ou `testbench/`, seule la racine `commons/package/` est ajoutée au contexte. Dans un espace contenant plusieurs racines, la recherche suit uniquement celle contenant le fichier actif.

Dans la racine `modules/`, les fichiers dont le nom commence par `tb_` ou se termine par `_tb` avant `.vhd` / `.vhdl` restent exclus, tout comme les entités suivant cette convention (exemples : `tb_sim_bus.vhd`, `controleur_tb.vhdl`, `TB_UART.VHD`). Quand le fichier actif est sous `testbench/`, le catalogue inclut aussi les fichiers et entités suivant cette convention.

Le traçage remonte les ports d’entrée vers leurs parents et cherche les sorties des sous-blocs qui pilotent le signal. Les entrées des autres sous-blocs, qui ne font que le consommer, sont ignorées. Les associations nommées, positionnelles et les aliases simples sont suivis. Lorsqu’un trajet descend dans un bloc générateur, il conserve l’instance traversée pour éviter de mélanger les utilisateurs d’une même entité.

Une expression logique, une affectation calculée ou un processus produisant le signal est un point de génération : le trajet s’y arrête et ce code reste cliquable. Il ne développe pas tous les signaux de contrôle de cette expression. Plusieurs affectations du même processus vers ce signal sont regroupées. Une constante ou une entrée amont peut aussi être la source retrouvée. Une interface inconnue n’est jamais supposée être une sortie génératrice.

Par défaut, les dossiers Vivado `*.cache`, `*.runs`, `*.sim`, `.Xil` et `ip_user_files` sont exclus. Dans **Options**, cocher **Inclure les fichiers générés** pour les inclure. `node_modules`, `.git`, `out` et `dist` restent exclus. La recherche porte sur les dossiers de l’espace de travail ouvert. Les candidats issus des sources sont proposés avant les copies générées lorsqu’ils sont disponibles.

Le panneau suit toujours le fichier VHDL actif. Les choix du signal et de l’architecture restent stables lorsqu’on déplace le curseur ; le contrôle de suivi du curseur a été retiré. **Actualiser** recalcule les vues du fichier actif ; les modifications du fichier, même non enregistrées, les actualisent aussi automatiquement.

Les commandes F12 (déclaration), Maj+F12 (références), F2 (renommage) et Outline restent disponibles.

## Portée de l’analyse

À l’ouverture, l’explorateur affiche d’abord le contenu du fichier actif et lance la recherche des chemins dans le projet si **Connexions** est cochée. Si cette case est décochée, aucun catalogue ni traçage du projet n’est lancé. Aucun parcours du projet n’est effectué au démarrage de VS Code sans ouverture de l’explorateur, au survol ou en F12. Les structures et les FSM déjà lues sont réutilisées tant que le fichier reste identique.

La vue **Connexions** construit automatiquement un catalogue des noms d’entités et d’instanciations. Les fichiers sont lus en arrière-plan sans les ouvrir dans l’éditeur ni lancer leurs diagnostics ou leurs FSM. Les architectures nécessaires aux raccordements sont ensuite résolues. Le catalogue est réutilisé quand on change de signal ou de fichier ; les fichiers déjà parcourus sont conservés quand une recherche est interrompue par une nouvelle sélection. **Actualiser** ou **Actualiser les connexions** reconstruit le catalogue pour intégrer les fichiers créés ou modifiés sur disque. Il n’y a pas de surveillance globale du projet.

Pendant la recherche, l’interface indique la remontée de l’origine. Elle n’affiche pas les consommateurs du signal en attendant le résultat. Les interfaces d’entités et de composants donnent le sens des ports ; les interfaces séparées des architectures sont résolues lorsqu’une définition est unique. Une origine introuvable reste indiquée comme partielle. Les types d’état définis dans un package externe ne sont pas encore chargés automatiquement pour la FSM. Un fichier contenant seulement une entité ou un package affiche un message indiquant qu’aucune architecture n’a été reconnue.

F12, Maj+F12 et F2 utilisent uniquement le document concerné. La commande de vérification concerne le fichier actif. Les diagnostics affichés avec la source **vhdl** (par exemple UNISIM ou les unités dupliquées de fichiers Vivado générés) viennent d’un autre service de langage installé dans VS Code ; modifier le périmètre de cet explorateur ne change pas sa configuration.

Cette analyse de code source n’effectue pas l’élaboration VHDL : génériques, configurations, conditions de génération, bibliothèques et alias complexes ne sont pas entièrement résolus. Plusieurs instanciations d’une entité sont des contextes possibles, pas une netlist élaborée. Les conditions affichées ne constituent pas une vérification logique exhaustive. Les états calculés par une fonction, les sélecteurs complexes et les boucles nécessitant un déroulement peuvent donner une analyse partielle, signalée sous la FSM. Le nombre de chemins symboliques est limité à 256 par état ; l’interface signale les dépassements. Aucune garantie de prise en charge de toutes les écritures VHDL n’est donnée.

La hiérarchie s’arrête après cinq niveaux ou 180 instances. La recherche d’origine s’arrête après 32 étapes, 180 maillons ou 64 trajets possibles. Une origine incomplète est indiquée sur le trajet ; les fichiers restent cliquables pour poursuivre. Le graphe et le détail affichent uniquement le trajet choisi. L’interface ne présente plus de panneau général d’informations sur la recherche. Les références et renommages F12/Maj+F12/F2 restent basés sur les noms et peuvent inclure des homonymes.

Les règles personnelles de codage restent différées ; les contrôles génériques de style sont désactivés par défaut. Aucun outil de compilation, simulation ou synthèse n’est lancé.

## Développement

```sh
npm install
npm test
npm run package
```

La commande de paquet compile les sources et crée `hdl-codage-perso-0.8.8.vsix`. Installation locale dans VS Code : Extensions → `…` → **Install from VSIX…**, puis **Developer: Reload Window**. Aucun service distant ou abonnement n’est utilisé par l’explorateur.
