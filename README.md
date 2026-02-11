# pi-extensions

extensions for [pi](https://github.com/badlogic/pi-mono) coding agent, packaged as a nix flake

## extensions

- **pi-idle-timer** — cache TTL countdown bar in the status line
- **pi-notify** — desktop notifications and sounds via notify-send/pw-play
- **pi-web-fetch** — `web_fetch` tool for fetching URLs with optional HTML stripping

## usage

add as a flake input:

```nix
inputs.pi-extensions = {
  url = "git+file:///home/rowan/dev/nix/pi-extensions";
  inputs.nixpkgs.follows = "nixpkgs";
};
```

add the notify config module to home-manager (if using pi-notify):

```nix
home-manager.sharedModules = [
  pi-extensions.homeManagerModules.pi-notify
];
```

then in your pi config:

```nix
programs.pi = {
  extensionPackages = [
    pi-extensions.packages.${pkgs.system}.pi-idle-timer
    pi-extensions.packages.${pkgs.system}.pi-notify
  ];
};

# optional: configure pi-notify sounds
programs.pi-notify = {
  enable = true;
  sounds = {
    agentEnd = "${pkgs.yaru-theme}/share/sounds/Yaru/stereo/complete.oga";
    error = "${pkgs.yaru-theme}/share/sounds/Yaru/stereo/dialog-error.oga";
  };
};
```
