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
        knowledge = {
          pkgs,
          lib,
          ...
        }: {
          imports = [./modules/knowledge.nix];
          config.programs.pi.knowledge.package =
            lib.mkDefault inputs.self.packages.${pkgs.system}.knowledge;
        };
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
        mkExt = name:
          pkgs.runCommand "${name}.ts" {} ''
            cp ${./extensions/${name}/index.ts} $out
          '';

        # directory extension: name has no .ts suffix, copied as a dir
        mkExtDir = name:
          pkgs.runCommand name {} ''
            cp -r ${./extensions/${name}} $out
          '';

        # directory extension with npm deps
        mkExtNpm = name: attrs:
          (pkgs.buildNpmPackage ({
              pname = name;
              version = "0.0.0";
              src = ./extensions/${name};
              dontNpmBuild = true;
              installPhase = ''
                mkdir -p $out
                cp -r . $out/
              '';
            }
            // attrs))
          .overrideAttrs {inherit name;};
      in {
        devShells.default = pkgs.mkShell {
          packages = [pkgs.nodejs];
        };

        packages = {
          idle-timer = mkExt "idle-timer";
          notify = mkExt "notify";
          plan-mode = mkExtDir "plan-mode";
          knowledge = mkExt "knowledge";
          web-fetch = mkExtNpm "web-fetch" {
            npmDepsHash = "sha256-83vcauvfEr4KmnqW4Zb/v3YBgPjXeTVqlVxrqJ9pqGI=";
          };
          web-search = mkExt "web-search";
          web-codesearch = mkExt "web-codesearch";
        };
      };
    };
}
