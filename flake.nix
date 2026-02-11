{
  description = "extensions for pi coding agent";

  inputs = {
    nixpkgs.url = "git+https://github.com/nixos/nixpkgs?shallow=1&ref=nixos-unstable";
    flake-parts = {
      url = "git+https://github.com/hercules-ci/flake-parts?shallow=1";
      inputs.nixpkgs-lib.follows = "nixpkgs";
    };
  };

  outputs = inputs @ {flake-parts, ...}:
    flake-parts.lib.mkFlake {inherit inputs;} {
      systems = [
        "x86_64-linux"
        "aarch64-linux"
        "x86_64-darwin"
        "aarch64-darwin"
      ];

      flake.homeManagerModules = {
        pi-notify = import ./modules/pi-notify.nix;
      };

      perSystem = {pkgs, ...}: {
        packages = {
          pi-idle-timer = pkgs.runCommand "pi-idle-timer.ts" {} ''
            cp ${./extensions/pi-idle-timer/index.ts} $out
          '';
          pi-notify = pkgs.runCommand "pi-notify.ts" {} ''
            cp ${./extensions/pi-notify/index.ts} $out
          '';
          pi-web-fetch = pkgs.runCommand "pi-web-fetch.ts" {} ''
            cp ${./extensions/pi-web-fetch/index.ts} $out
          '';
        };
      };
    };
}
