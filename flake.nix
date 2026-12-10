{
  description = "Pig, a Pi VM powered by Gondolin and QEMU";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs = { nixpkgs, ... }:
    let
      system = "x86_64-linux";
      pkgs = nixpkgs.legacyPackages.${system};
      inherit (pkgs) lib;
      pig = pkgs.buildNpmPackage {
        pname = "pig";
        version = (builtins.fromJSON (builtins.readFile ./package.json)).version;
        src = ./.;
        nodejs = pkgs.nodejs_24;
        npmDeps = pkgs.importNpmLock { npmRoot = ./.; };
        npmConfigHook = pkgs.importNpmLock.npmConfigHook;

        doCheck = true;
        checkPhase = ''
          runHook preCheck
          npm run check
          runHook postCheck
        '';

        makeWrapperArgs = [
          "--prefix" "PATH" ":" (lib.makeBinPath [
            pkgs.nodejs_24
            pkgs.qemu
            pkgs.cpio
            pkgs.lz4
            pkgs.e2fsprogs
            pkgs.which
            pkgs.docker-client
          ])
        ];
      };
    in
    {
      packages.${system}.default = pig;
      apps.${system}.default = {
        type = "app";
        program = "${pig}/bin/pig";
        meta.description = "Run Pig in a Gondolin/QEMU VM";
      };
      checks.${system}.default = pig;
    };
}
