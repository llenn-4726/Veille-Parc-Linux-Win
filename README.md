# Veille-Parc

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

L'application lit réellement le nom du PC, le système d'exploitation, l'occupation CPU/RAM, les volumes de disque (espace utilisé et restant), les adresses IP/masques/MAC des interfaces et le temps depuis le démarrage. Clique sur un PC pour développer ses détails réseau. Les informations locales sont actualisées toutes les quatre secondes.

## Ajouter un client Linux

L'application admin écoute les rapports clients sur le port TCP `38741` et affiche un code d'association dans la section « Autres ordinateurs ». Le code est créé automatiquement au premier démarrage et conservé dans le dossier de configuration de l'application. Dans le pare-feu, n'autorise ce port que depuis le réseau local de confiance. Les rapports HTTP ne sont pas chiffrés : ne pas exposer ce port à Internet ou à un réseau public.

Le client Linux se trouve dans `client-linux/`. Il envoie CPU, RAM, volumes, état réseau, IP/masque/MAC et temps de démarrage toutes les cinq secondes. Il ne collecte pas de fichiers ni de processus et ne recherche pas de machines sur le réseau. Après 15 secondes sans rapport, l'ordinateur apparaît déconnecté.
