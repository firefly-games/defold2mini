# Example project startup tests

The repository root is the API test project. Build it with Defold 1.14.2 to test the startup layouts and a named content archive:

```sh
node bin/defold-minigame.mjs build --project . --bob <bob.jar> --java <java> --settings example/wechat_startup.settings --all-packages --platform wechat --appid <app-id> --package-config example/packages.json --boot-layout main --output <main-output>
```

Use `engine-subpackage` and a separate output to compare the layouts. The settings overlay keeps the regular API example usable on older Defold versions. For measurements, build once and export the same HTML5 bundle and package files twice.

In WeChat DevTools run the unattended API tests. The package test selects a package declared by the current layout. The content tests load the marker from the `next` ZIP, unmount the archive, and release the staged file. After the example becomes interactive it may pre-download `extras`. Use a real authorized App ID for regular subpackage support.
