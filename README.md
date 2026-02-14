# pi-extensions

extensions for [pi](https://github.com/badlogic/pi-mono) coding agent, packaged as a nix flake

## extensions

- **idle-timer** — cache TTL countdown bar in the status line
- **notify** — desktop notifications and sounds via notify-send/pw-play
- **plan-mode** — read-only exploration mode with plan tracking
- **web-fetch** — `web_fetch` tool for fetching URLs with optional HTML stripping

## usage

add as a flake input:

```nix
inputs.pi-extensions = {
  url = "git+file:///home/rowan/dev/nix/pi-extensions";
  inputs.nixpkgs.follows = "nixpkgs";
};
```

add the notify config module to home-manager (if using notify):

```nix
home-manager.sharedModules = [
  pi-extensions.homeManagerModules.notify
];
```

then in your pi config:

```nix
programs.pi = {
  extensionPackages = [
    pi-extensions.packages.${pkgs.system}.idle-timer
    pi-extensions.packages.${pkgs.system}.notify
  ];
};

# optional: configure notify sounds
programs.pi-extensions-notify = {
  enable = true;
  sounds = {
    agentEnd = "${pkgs.yaru-theme}/share/sounds/Yaru/stereo/complete.oga";
    error = "${pkgs.yaru-theme}/share/sounds/Yaru/stereo/dialog-error.oga";
  };
};
```
