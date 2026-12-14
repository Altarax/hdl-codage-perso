# Disposition des machines d’état

Le [contrôleur fictif](../examples/controller.vhd) illustre le cycle `IDLE → RUN → FINISH → IDLE`. Il reste dans `RUN` tant que `ready_s` ne vaut pas `'1'`.

![Machine à trois états du contrôleur fictif](design-propose/fsm.png)

Le diagramme regroupe les conditions qui relient le même couple d’états. Chaque condition reste accessible dans les détails de la transition, avec un lien vers sa ligne de code.

Les états de reset ouvrent le parcours du graphe. Le nombre de colonnes s’adapte à la largeur du panneau. Pour les machines de taille moyenne, plusieurs ordres sont comparés selon les croisements et la longueur totale des flèches. Les liaisons suivent des couloirs entre les cartes. Les branches denses conservent leur espace horizontal et vertical pour garder les libellés lisibles.

Les retours sont en pointillés. Une boucle sur un état apparaît sous forme de bouton ↻ dans sa carte. Cliquer sur un état met en évidence ses liaisons entrantes en vert et sortantes en bleu. Cliquer sur une flèche ou sur ↻ expose ses conditions. Échap ou **Tout voir** rétablit l’ensemble.
