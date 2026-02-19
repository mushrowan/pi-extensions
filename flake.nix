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
        notify = {
          pkgs,
          lib,
          ...
        }: {
          imports = [./modules/notify.nix];
          config.programs.pi.notify.package =
            lib.mkDefault inputs.self.packages.${pkgs.system}.notify;
        };
        web-search = {
          pkgs,
          lib,
          ...
        }: {
          imports = [./modules/web-search.nix];
          config.programs.pi.web-search.package =
            lib.mkDefault inputs.self.packages.${pkgs.system}.web-search;
        };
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

        # directory extension with npm dependencies
        mkExtNpm = name: hash:
          pkgs.buildNpmPackage {
            pname = name;
            version = "0.1.0";
            src = ./extensions/${name};
            npmDepsHash = hash;
            dontNpmBuild = true;
            installPhase = ''
              runHook preInstall
              mkdir -p $out
              cp -r . $out/
              runHook postInstall
            '';
          };
      in {
        packages = {
          idle-timer = mkExt "idle-timer";
          notify = mkExt "notify";
          plan-mode = mkExtDir "plan-mode";
          web-fetch = mkExt "web-fetch";
          web-search = mkExtNpm "web-search" "sha256-XafvTcMOXZlYVBJn1aluEZ+2WQiL3FCV50k6vh2f+tE=";
        };
      };
    };
}
