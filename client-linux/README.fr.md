# Client Veille-Parc pour Linux

*[English version](README.md)*

L'agent lit les ressources du PC et envoie un rapport à l'application admin toutes les 5 secondes. Il ne collecte pas de fichiers, de processus ni de mots de passe. Il ne cherche pas d'autres appareils.

## Configuration et lancement

1. Sur l'ordinateur admin, lance Veille-Parc et connecte-toi. Dans **Associer un client**, relève l'adresse IP de l'admin, copie le code d'association et note le **code de vérification** des rapports chiffrés (16 caractères, par exemple `3A9F C271 0B5E D418`).
2. Sur l'ordinateur Linux client, décompresse le ZIP.
3. Lance `./veille-parc-client`. Le programme s'installe dans `~/.local/bin`, puis une fenêtre graphique demande l'adresse IPv4 de l'admin, le code d'association et le code de vérification. La fenêtre est en français si la session Linux est en français, en anglais sinon.
4. Clique sur **Enregistrer et démarrer**. La fenêtre de configuration se ferme ; l'agent d'envoi démarre séparément en arrière-plan et transmet les mesures toutes les 5 secondes.

L'agent est ajouté au démarrage de session Linux (`~/.config/autostart/veille-parc-client.desktop`) : il reprend après redémarrage sans demander de reconfiguration. Pour modifier l'adresse ou le code, lance `~/.local/bin/veille-parc-client --configure`. Pour arrêter temporairement l'agent, termine « veille-parc-client » depuis le Moniteur système ; pour désactiver son démarrage automatique, supprime le fichier `.desktop` indiqué plus haut. Après 15 secondes sans rapport, le PC passe hors ligne dans le tableau de bord.

Un seul agent tourne par session : relancer le client alors qu'il est déjà actif ne crée pas de doublon. Une reconfiguration (`--configure`) est appliquée par l'agent en cours au rapport suivant, sans redémarrage. Le fichier `client.conf`, qui contient le code d'association, n'est lisible que par l'utilisateur.

## Sécurité réseau

Les rapports partent en HTTPS vers le port TCP 38742 de l'ordinateur admin, avec le code d'association. La console utilise son propre certificat, que le client épingle :

- Avec le **code de vérification**, le client n'accepte qu'un certificat dont l'empreinte SHA-256 commence par ce code : le code d'association n'est jamais envoyé à un autre ordinateur.
- Sans lui, le client fait confiance au premier certificat reçu (comme SSH).
- Dans les deux cas, l'empreinte complète est ensuite enregistrée dans `client.conf`. Un autre certificat plus tard arrête l'envoi avec une erreur au lieu d'envoyer ailleurs. Si la console a été réinstallée, relance `--configure` avec son nouveau code de vérification.

Une console antérieure à 0.4 n'a pas de rapports HTTPS : tant que le client n'a pas de code de vérification et n'a jamais vu de certificat, il se rabat sur HTTP clair, port 38741. HTTP clair n'est pas chiffré. La console peut le refuser (**Associer un client → Refuser les rapports en HTTP clair**). Autorise les ports 38741 et 38742 uniquement depuis le réseau local de confiance, jamais depuis Internet.

Ce binaire est compilé pour Linux x86_64 et utilise GTK 3 pour son formulaire de configuration. Le code source et son manifeste Cargo sont dans `source/`.
