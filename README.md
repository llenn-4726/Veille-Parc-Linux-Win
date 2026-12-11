# Veille-Parc

<img width="1254" height="1254" alt="Logo éco-tech _ planète terminale et arbres" src="https://github.com/user-attachments/assets/06af23d5-8e4d-4eef-a8d6-c2c397ae7e45" />

Application de bureau multiplateforme pour le projet de supervision du parc informatique du lycée. L'application utilise une fenêtre native Tauri 2, une interface JavaScript et un lanceur Rust.

## Préparer l'environnement

Installer Node.js (npm inclus) et Rust (`rustup`). La compilation Tauri demande aussi les outils système de la plateforme :

- **Windows :** Microsoft C++ Build Tools et le WebView2 Runtime.
- **Linux :** les paquets de développement système de Tauri/WebKitGTK pour la distribution utilisée (par exemple `webkit2gtk-4.1`, `build-essential`, `curl`, `wget`, `file`, `libxdo-dev`, `libssl-dev`, `librsvg2-dev` et `libayatana-appindicator3-dev` sur Debian/Ubuntu récents).

## Lancer en mode développement

Depuis la racine du dépôt :

```sh
npm install
npm run tauri dev
```

Une fenêtre Veille-Parc s'ouvre. Pour produire un installateur ou un binaire pour le système courant :

```sh
npm run tauri build
```

Les artefacts sont créés dans `src-tauri/target/release/bundle`. Il faut construire séparément sur Windows et Linux pour obtenir un paquet natif adapté à chaque système.

## État actuel

L'application lit réellement le nom du PC, le système d'exploitation, l'occupation CPU/RAM, les volumes de disque (espace utilisé et restant), les adresses IP/masques/MAC des interfaces et le temps depuis le démarrage. Clique sur un PC pour développer ses détails : graphique CPU/RAM des 30 dernières minutes, stockage et réseau. La recherche accepte un nom de PC ou une adresse IP. Les postes déjà vus sont conservés dans `clients.json` (dossier de configuration) et réapparaissent hors ligne au redémarrage de l'admin. Les informations locales sont actualisées toutes les quatre secondes.

## Journal, performances et alertes

- **Journal des sessions :** connexions et déconnexions des clients, IP source, refus du code d'association et échecs de notification. Cinq refus du code depuis la même IP en une minute créent une alerte de sécurité. L'application n'a pas de comptes d'utilisateurs : elle ne peut donc pas enregistrer de connexion ou de déconnexion d'un utilisateur humain. Le journal conserve les événements pendant 90 jours et affiche les 10 000 plus récents.
- **Performances :** chaque rapport Linux est associé à la route reçue, une version de l'application et un identifiant de trace. Veille-Parc affiche CPU, RAM, disque, latence P95/P99 de réception, débit et erreurs HTTP sur les cinq dernières minutes. Les mesures brutes sont consultables sur 24 heures ; les percentiles agrégés par tranche de 15 minutes restent 30 jours.
- **Alertes de performance :** par défaut, le P95 CPU au-dessus de 85 %, RAM au-dessus de 90 % ou disque au-dessus de 95 %, ou la latence P95 du récepteur au-dessus de 800 ms pendant trois minutes ouvre un incident. Le taux d'erreur HTTP supérieur à 2 % pendant cinq minutes déclenche aussi une alerte. Les seuils et durées sont réglables dans « Notifications ». Le retour à la normale ferme l'incident et envoie un message de résolution si un webhook performance est configuré.
- **Notifications :** trois webhooks HTTPS peuvent être configurés séparément pour les alertes de sécurité, les postes hors ligne et les performances. Les webhooks Discord et Slack compatibles sont pris en charge. Le cooldown par événement est réglable ; les URL restent dans le dossier de configuration utilisateur, avec des permissions privées sous Linux. Les fournisseurs email, SMS et push ne sont pas inclus.

## Ajouter un client Linux

L'application admin écoute les rapports clients sur le port TCP `38741` et affiche un code d'association dans la section « Associer un client ». Le code est créé automatiquement au premier démarrage et conservé dans le dossier de configuration de l'application. Dans le pare-feu, n'autorise ce port que depuis le réseau local de confiance. Les rapports HTTP ne sont pas chiffrés : ne pas exposer ce port à Internet ou à un réseau public.

Le client Linux se trouve dans `client-linux/`. Il envoie CPU, RAM, volumes, état réseau, IP/masque/MAC et temps de démarrage toutes les cinq secondes. Il ne collecte pas de fichiers ni de processus et ne recherche pas de machines sur le réseau. Après 15 secondes sans rapport, l'ordinateur apparaît déconnecté. Un poste hors ligne peut être retiré de la liste depuis ses détails (« Retirer ce poste de la liste ») ; il réapparaît s'il renvoie un rapport.

Chaque client est identifié par son nom d'hôte suivi d'un identifiant aléatoire conservé localement : deux PC portant le même nom (salle clonée) apparaissent séparément.
