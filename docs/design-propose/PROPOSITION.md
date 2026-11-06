# Proposition de design — Explorateur VHDL

Statut : direction intégrée dans la version 0.7.0. L’utilisateur a demandé de conserver des blocs rectangulaires pour les connexions ; la version livrée respecte ce choix. Les maquettes initiales ci-dessous restent des illustrations et ne représentent pas une analyse du projet réel. Les règles à jour sont dans docs/UX.md.

Le contrôleur fictif [controller.vhd](../../examples/controller.vhd) illustre les vues suivantes. [Connexions](../explorateur-vhdl-0.7.0.png), [FSM](../explorateur-fsm-0.7.0.png), [Vues partagées](../explorateur-partage-0.7.0.png).

## Maquettes initiales

### Connexions — vue large

![Maquette Connexions : un parcours lisible sans cadres autour des étapes](connexions.png)

### FSM

Le contrôleur passe de `IDLE` à `RUN` sur une demande de démarrage. Il attend le signal `ready_s`, passe à `FINISH` puis revient à `IDLE`.

![Maquette FSM : un état sélectionné et ses transitions mises en avant](fsm.png)

### Panneau étroit

![Maquette pour un panneau étroit : parcours vertical](panneau-etroit.png)

## Comprendre l’usage

- Produit : extension personnelle VS Code, prototype déjà utilisable.
- Surface : outil de lecture d’un circuit, souvent ouvert à côté du code dans une zone étroite.
- Utilisateur : développeur VHDL explorant un projet existant.
- Objets : fichier actif, architecture, signal, port, instance, état, transition.
- Parcours principal : ouvrir depuis le fichier actif → choisir un port → identifier son générateur et les étapes intermédiaires → ouvrir le code correspondant.
- Première décision : le signal à examiner ; le contexte du fichier et de l’architecture doit être repris automatiquement.
- Succès : distinguer immédiatement la source et la cible, lire chaque étape sans déchiffrer de minuscules étiquettes, rejoindre le bon fichier d’un clic.
- Récupération : changer le signal, cadrer le parcours, reprendre une analyse arrêtée, connaître la limite d’une origine partielle.
- Écran étroit : conserver le port et le trajet avant les réglages et les tables.
- Caractère : précis, calme, intégré à VS Code. Pas d’identité marketing ni de nouvelle police imposée.
- Risques : remplacer les bordures par une interface sans repères ; cacher des actions utiles ; retirer l’affichage simultané ; rendre les conditions accessibles uniquement au survol.
- Fondations proposées : conserver la webview existante, ses contrôles natifs et les couleurs/polices VS Code. Aucune nouvelle bibliothèque nécessaire pour cette direction.

## Diagnostic de la version actuelle

Observations fondées sur les captures de l’utilisateur, les assets actuels et l’aperçu local de la webview. Cet aperçu utilise le petit exemple fourni avec l’extension ; il ne dispose pas du projet réel ni d’un résultat de traçage inter-fichiers.

1. **Les contours ont trop de rôles.** Cartes, champs, options activées, boutons, compteurs, séparateurs et nœuds utilisent tous des contours proches. Leur accumulation forme une grille que l’œil doit traverser avant de comprendre le circuit.
2. **Les vues ont le même poids.** Connexions, FSM et table des signaux se disputent l’espace. Le résultat pertinent au travail en cours ne domine pas.
3. **Les commandes repoussent le résultat.** Marque, fichier, architecture, suivi, vues, dossiers, titre, signal et zoom occupent plusieurs rangées avant le graphe. Les commandes de zoom ajoutent encore une bande séparée.
4. **Certaines informations sont répétées.** Le port sélectionné et les extrémités du trajet apparaissent dans des contrôles, un résumé et le graphe. Les trois sections détaillées sous le graphe ajoutent une seconde structure visuelle.
5. **Les nœuds ressemblent aux contrôles.** Les rectangles du circuit utilisent la même grammaire que les champs et les panneaux. Des titres, noms de signaux et chemins très petits accentuent cette confusion.
6. **Les couleurs hiérarchisent peu les liaisons FSM.** Beaucoup de traits bleus se ressemblent ; lire les conditions demande de suivre plusieurs lignes concurrentes.

Cause principale : l’écran a grandi par ajout de panneaux et de réglages. Une refonte de l’organisation de la page est préférable à une nouvelle série de retouches de bordures. Le moteur d’analyse et de traçage peut être conservé.

## Directions envisagées

| Direction | Intérêt | Limite |
| --- | --- | --- |
| Garder la grille et atténuer les contours | Petit changement, vues simultanées inchangées | La concurrence entre vues et le nombre de rangées de réglages subsistent |
| **Une vue principale, comparaison à la demande** | Donne l’espace au circuit ; garde les autres vues à un clic | Change les habitudes de disposition, à rendre explicite et réversible |
| Arborescence et inspecteur toujours ouverts | Adapté à une exploration poussée | Consomme trop de largeur à côté de l’éditeur |

Direction recommandée : **une vue principale et un mode partagé optionnel**. Les cases de choix des vues restent accessibles dans « Vues ». Les vues activées ont des onglets simples ; une option de disposition permet de retrouver l’affichage simultané. L’état est mémorisé. La proposition ne retire donc pas la possibilité de comparer connexions et FSM.

Le changement de disposition ne modifie pas la règle de recherche : décocher Connexions arrête le catalogue et le traçage ; les vues locales du fichier actif restent disponibles. La disposition et le périmètre des fichiers gardent des réglages distincts.

## Composition proposée

1. **En-tête compact** : fichier actif, architecture, actualiser, options. Le nom de l’extension devient discret ; le contexte du code domine.
2. **Navigation légère** : Connexions, FSM, Hiérarchie, Ports et signaux, puis Vues. Texte et un repère sous la vue active, sans boîte autour de chaque onglet.
3. **Contexte de la vue** : Dossiers du projet reste au-dessus d’Origine du signal ; son résumé montre le périmètre choisi. Le port sélectionné est le titre lisible de la vue, dans un sélecteur clairement activable. Suivre le curseur reste directement accessible.
4. **Espace de travail continu** : fond du thème, sans carte extérieure, sous-carte ou cadre supplémentaire autour du graphe. Le contenu occupe la hauteur disponible.
5. **Outils discrets dans le graphe** : zoom et Cadrer en bas à droite. Ils restent accessibles au clavier et visibles sans dépendre d’un survol. Ctrl + molette et le déplacement par glisser sont conservés.
6. **Détails à la demande** : Chemin dans le projet reste repliable. Les raccordements et références se regroupent dans un espace de détails, au lieu de trois bandes équivalentes toujours présentes.

## Connexions

- Montrer un seul parcours de la source au port choisi, comme aujourd’hui.
- Choix retenu après retour utilisateur : **blocs rectangulaires sobres**, avec un fond discret et un contour aux extrémités. La source est explicitement nommée ; la cible est explicitement marquée Port sélectionné.
- Garder le nom du signal dominant et le fichier sur une seconde ligne. La distinction ne repose pas seulement sur la couleur.
- Utiliser le vert pour la source et le bleu pour la cible. Les passages et les liaisons ordinaires sont neutres.
- Trajet horizontal pour quelques étapes dans une vue large ; vertical dans une vue étroite ou lorsque le trajet est long. Préserver la taille du texte plutôt que tout réduire pour faire tenir le parcours.
- Conserver les liens directs vers le code. Les noms longs ne doivent pas être irrémédiablement tronqués : largeur adaptée ou retour à la ligne dans la vue verticale, avec nom complet accessible au clavier.
- Afficher le choix d’origine seulement lorsqu’il existe plusieurs candidats. Conserver leur contexte d’instance et de fichier.
- Afficher l’avertissement d’origine partielle près du trajet ; ne jamais dessiner un générateur confirmé si l’analyse ne l’a pas identifié.
- Préserver les exclusions : dossiers décochés et fichiers/entités `tb_*` / `*_tb`.

## FSM

- Conserver une forme propre aux états : surfaces pleines et sobres, avec un contour seulement pour l’état sélectionné ou le focus.
- Réserver l’accent aux transitions de l’état examiné ; atténuer les autres sans les rendre illisibles.
- Éviter l’affichage systématique des identifiants T1, T2… sur toutes les flèches. Montrer les conditions du contexte examiné et conserver la table complète dans Transitions et conditions.
- Les informations doivent aussi être accessibles par sélection et au clavier, avec un affichage stable ; aucune condition indispensable uniquement dans une infobulle qui disparaît.
- Conserver les avertissements d’analyse partielle et l’entrée de reset. Un changement d’affichage ne doit pas être confondu avec une simulation de l’état courant du matériel.
- Pour une FSM complexe, proposer un examen centré sur l’état sélectionné avec retour à l’ensemble. Ce mode est explicite ; il ne supprime pas silencieusement des transitions.

## Hiérarchie et ports

- Hiérarchie : arborescence textuelle, indentation et chevrons ; souligner les liens au survol/focus plutôt que dessiner un cadre autour de chaque instance. Distinguer l’instance de la définition et afficher le fichier en second niveau.
- Ports et signaux : liste/table compacte sur la même surface, recherche accessible, noms dominants. Utiliser un fond alterné très léger ou le survol plutôt que des bordures autour des cellules.
- Dans le mode partagé, utiliser un seul séparateur redimensionnable entre les vues. Chaque vue garde un en-tête bref et son contexte, sans multiplier les cartes.

## Système visuel

Les couleurs ci-dessous servent uniquement aux maquettes sombres. L’implémentation doit utiliser les variables du thème VS Code et rester lisible en thème clair ou à contraste élevé.

| Rôle | Maquette | Usage |
| --- | --- | --- |
| Fond | `#20242B` | Espace principal continu |
| Surface | `#2A3039` | Menu, survol, états FSM |
| Texte | `#E3E7EF` | Noms et actions principales |
| Secondaire | `#A4AFBE` | Fichiers, légendes |
| Accent | `#85BEF5` | Vue active, cible et focus |
| Source | `#8AC9AC` | Origine confirmée |

- Police d’interface de VS Code ; monospace de l’éditeur pour les noms de signaux et expressions. Ce choix privilégie la continuité d’un outil de développement intégré.
- Noms dans les graphes : environ 14–16 px ; fichiers : 12–13 px ; titres : 20–24 px avec parcimonie. Ajuster selon le zoom de VS Code et la taille disponible.
- Rythme d’espacement simple : 8 / 16 / 24 / 32 px.
- Bordures limitées aux champs qui en ont besoin, aux menus et aux séparations structurelles. Aucun double contour, aucun quadrillage décoratif.
- Focus clavier perceptible : utiliser le contour existant ou un repère unique adapté au composant ; aucune action importante uniquement visible au survol.
- Pas de nouvelle ombre diffuse, de dégradé, de texture ou de police décorative : l’identité visuelle repose sur le parcours du signal.

## États à prévoir avant une implémentation

- Recherche en cours : petit indicateur près du signal, Annuler accessible ; garder la structure locale disponible.
- Origine introuvable ou partielle : formulation explicite et possibilité d’ouvrir les références.
- Aucune FSM : état vide court, pas de grand cadre vide conservé sans raison.
- Toutes les vues masquées ou tous les dossiers exclus : commande de réactivation directement accessible.
- Noms longs, nombreux candidats, trajet long, grand nombre d’états : conserver la lisibilité et une navigation stable.
- Mode partagé trop étroit : basculer vers les onglets ou une disposition verticale explicitement choisie, sans perdre les sélections.

## Périmètre de cette étape

L’étape initiale a fourni une analyse et trois maquettes : Connexions, FSM, panneau étroit. La demande suivante a autorisé l’implémentation ; les captures de la version 0.7.0 sont liées en tête du document. Les connexions livrées conservent leurs blocs rectangulaires.

Avant une future livraison : examiner ces dispositions dans la largeur réelle du panneau VS Code, puis vérifier les états vide/partiel/chargement, le focus clavier, les noms longs et les thèmes clair/sombre/contraste élevé. Les maquettes seules ne démontrent ni le fonctionnement des interactions ni l’accessibilité finale.
