# WeChat startup sample

This sample starts with a three-tap interaction in the Base archive. It asks WeChat to download the next level as soon as the first screen accepts input. On the third tap it activates the subpackage, stages its ZIP in the engine file system, mounts it, and enables the next collection.

Copy this folder and the repository's `minigame/` folder into an isolated Defold project. The copied `minigame/` folder should be next to `game.project`. Use a Defold 1.14.2 Bob JAR and its JDK. From the repository run the CLI twice with different output directories and one of the values `engine-subpackage` and `main` for `<layout>`.

```sh
node bin/defold-minigame.mjs build --project <sample-project> --bob <bob.jar> --java <java> --all-packages --platform wechat --appid <app-id> --package-config <sample-project>/packages.json --boot-layout <layout> --output <output-directory>
```

The Archive Manifest puts the resources under `/next/` into the named package. The exporter copies that ZIP into the WeChat `next` subpackage. To isolate startup layout from the pre-download policy, use the same package config for both variants. Change `prefetch` to `manual` to measure the transition without automatic pre-download.

In WeChat DevTools or on a phone, check that the first screen appears and accepts taps, and that the third tap shows the text “Second level loaded from a content archive”. The console reports the startup stages and the call to load the next collection. Test package downloads with a real WeChat App ID.
