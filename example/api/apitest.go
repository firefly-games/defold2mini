components {
  id: "gui"
  component: "/example/api/apitest.gui"
}
components {
  id: "driver"
  component: "/example/api/apitest.script"
}
embedded_components {
  id: "tone"
  type: "sound"
  data: "sound: \"/example/api/assets/tone.wav\"\n"
  ""
}
components { id: "paused" component: "/example/api/pause/paused.collectionproxy" }
components { id: "next" component: "/example/api/next.collectionproxy" }
