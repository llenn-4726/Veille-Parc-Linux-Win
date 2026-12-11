# Client Veille-Parc pour Linux

*[English version](README.md)*

L'agent lit les ressources du PC et envoie un rapport à l'application admin toutes les 5 secondes. Il ne collecte pas de fichiers, de processus ni de mots de passe. Il ne cherche pas d'autres appareils.

## Configuration et lancement

1. Sur l'ordinateur admin, lance Veille-Parc et connecte-toi. Dans **Associer un client**, relève l'adresse IP de l'admin et copie le code d'association.
2. Sur l'ordinateur Linux client, décompresse le ZIP.
3. Lance `./veille-parc-client`. Le programme s'installe dans `~/.local/bin`, puis une fenêtre graphique demande l'adresse IPv4 de l'admin et le code d'association. La fenêtre est en français si la session Linux est en français, en anglais sinon.
4. Clique sur **Enregistrer et démarrer**. La fenêtre de configuration se ferme ; l'agent d'envoi démarre séparément en arrière-plan et transmet les mesures toutes les 5 secondes.

L'agent est ajouté au démarrage de session Linux (`~/.config/autostart/veille-parc-client.desktop`) : il reprend après redémarrage sans demander de reconfiguration. Pour modifier l'adresse ou le code, lance `~/.local/bin/veille-parc-client --configure`. Pour arrêter temporairement l'agent, termine « veille-parc-client » depuis le Moniteur système ; pour désactiver son démarrage automatique, supprime le fichier `.desktop` indiqué plus haut. Après 15 secondes sans rapport, le PC passe hors ligne dans le tableau de bord.

Un seul agent tourne par session : relancer le client alors qu'il est déjà actif ne crée pas de doublon. Une reconfiguration (`--configure`) est appliquée par l'agent en cours au rapport suivant, sans redémarrage. Le fichier `client.conf`, qui contient le code d'association, n'est lisible que par l'utilisateur.

## Sécurité réseau

Le serveur admin écoute sur le port TCP 38741 et exige le code d'association. Autorise ce port uniquement depuis le réseau local de confiance. Les rapports HTTP ne sont pas chiffrés : ne pas exposer ce port à Internet ou à un réseau public.

Ce binaire est compilé pour Linux x86_64 et utilise GTK 3 pour son formulaire de configuration. Le code source et son manifeste Cargo sont dans `source/`.
