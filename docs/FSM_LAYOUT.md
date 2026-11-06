# Règle de disposition des FSM — 0.8.0

Implémentation : `media/fsm-layout.js`. Le module ne relit ni ne réinterprète le VHDL. Il place les états et les transitions déjà reconnus par l’analyse.

## Entrées et préservation des données

- Un état est conservé avec son nom, sa position source et son indication de reset.
- Les chemins conditionnels partageant le même couple source/cible sont regroupés pour dessiner une seule flèche. Chaque condition et chaque position source restent présentes dans le groupe et dans la table.
- Le degré et la densité sont calculés sur ces liaisons distinctes, et non sur le nombre brut de conditions.
- Aucune transition n’est retirée pour alléger le graphe. Les cibles inconnues relèvent des limites déjà signalées par l’analyse.

## Placement

1. Parcours en largeur depuis les états de reset, puis les composantes restantes dans l’ordre d’origine. Les voisins sont ordonnés de manière déterministe.
2. Placement en serpentin dans une grille d’une à quatre colonnes. Le nombre de colonnes dépend de la largeur disponible et de la largeur lisible des noms.
3. Largeur initiale d’un état : au moins 176 px ; estimation du nom à 8,5 px par caractère plus 44 px de marge, plafonnée à 320 px avant prise en compte des ports.
4. Hauteur initiale : 58 px. Les ports sont espacés de 14 px. Agrandir les états si le nombre de ports sur un côté le nécessite.
5. Mode renforcé si plus de cinq états, degré maximal supérieur à quatre, ou plus de 1,6 liaison distincte par état. Espaces internes minimaux : 132 px entre colonnes, 120 px entre lignes ; sinon 104 et 96 px.
6. Si les ports et couloirs élargissent trop le dessin, réduire le nombre de colonnes et recalculer. Ne pas réduire automatiquement la police pour faire tenir le graphe.

## Routage

- États voisins sur une ligne : ports latéraux et voie verticale dans le couloir qui les sépare.
- États voisins dans une colonne : ports haut/bas et voie horizontale dans le couloir qui les sépare.
- Autres liaisons : sortie latérale, couloir vertical, couloir de la ligne cible, arrivée par le haut ou le bas. Les retours et boucles utilisent aussi des voies réservées.
- Deux segments dont les intervalles se chevauchent dans le même couloir reçoivent des voies différentes. Espacement entre voies : 18 px. Chaque couloir s’agrandit selon son nombre de voies.
- Les coins sont arrondis dans la limite de 9 px et de la longueur disponible.
- La flèche sélectionnée est redessinée au premier plan après le clic. Le survol change uniquement les styles ; déplacer l’élément sous le pointeur avant le clic peut empêcher sa sélection.

## Lecture

Les états et liaisons ont plus de contraste. Les conditions ne sont jamais posées sur les traits. Un clic sur une liaison fixe sa sélection, affiche toutes ses conditions et filtre explicitement la table. Les liens de ligne ouvrent le code exact de chaque condition. Tout voir ou Échap retire le filtre. Le survol et le focus n’exigent pas de déplacer la souris pour garder une condition lisible.

Une FSM dense ou haute prend la hauteur nécessaire dans la page. La molette normale fait défiler cette page ; Ctrl + molette garde le zoom autour du pointeur. Cadrer ajuste la largeur d’un diagramme développé pour préserver sa lecture verticale. Un dessin plus large que le panneau reste accessible par déplacement et défilement horizontal.

## Limites

Le routage réserve des couloirs entre les cellules pour éviter de traverser les états. Des croisements entre liaisons restent possibles : cet algorithme ne cherche pas un minimum global de croisements et ne garantit pas un dessin planaire. Les conditions calculées restent celles du parseur ; ce placement ne prouve ni leur validité logique ni l’exhaustivité de l’élaboration VHDL. Les grosses machines peuvent demander davantage de défilement.
