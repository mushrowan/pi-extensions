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

      perSystem = {pkgs, ...}: let
        # single-file extension: name ends in .ts, copied as one file
        mkExt = name: pkgs.runCommand "${name}.ts" {} ''
          cp ${./extensions/${name}/index.ts} $out
        '';

        # directory extension: name has no .ts suffix, copied as a dir
        # pi discovers these via extensions/*/index.ts
        mkExtDir = name: pkgs.runCommand name {} ''
          cp -r ${./extensions/${name}} $out
        '';
      in {
        packages = {
          pi-idle-timer = mkExt "pi-idle-timer";
          pi-notify = mkExt "pi-notify";
          pi-plan-mode = mkExtDir "pi-plan-mode";
          pi-web-fetch = mkExt "pi-web-fetch";
        };
      };
    };
}
