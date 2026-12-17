# Changelog

## [0.32.0](https://github.com/raph714/roguetoday.events/compare/v0.31.0...v0.32.0) (2026-12-16)


### Features

* server sweep finds more websites: more domain guesses, contact pages, stricter area check ([893193e](https://github.com/raph714/roguetoday.events/commit/893193e3c1b3a8dce8f3c8f07e111e141b07f4ac596bd540c185384c9b9da46c))

## [0.31.0](https://github.com/raph714/roguetoday.events/compare/v0.30.0...v0.31.0) (2026-12-16)


### Features

* server sweep finds leads' websites from roster pages, listings and guessed domains ([623ab1e](https://github.com/raph714/roguetoday.events/commit/623ab1e3fad765007ed824a1fce1957410c365bfb4466474f03f456d94dc11bf))

## [0.30.0](https://github.com/raph714/roguetoday.events/compare/v0.29.0...v0.30.0) (2026-12-16)


### Features

* find missing links by guessing Instagram handles and with missing_links/set_links ([6f0c171](https://github.com/raph714/roguetoday.events/commit/6f0c17107f135f8ed4d7ab1381b7a1528b3c1de1cf74006d44c337d754a6ee4c))

## [0.29.0](https://github.com/raph714/roguetoday.events/compare/v0.28.1...v0.29.0) (2026-12-16)


### Features

* server sweep that scans leads without AI, with a compact review queue ([dd95cf6](https://github.com/raph714/roguetoday.events/commit/dd95cf6520621e4b0294e4d187a9719af22156c3aa55b9608458dc3a7a2fc0f6))

## [0.28.1](https://github.com/raph714/roguetoday.events/compare/v0.28.0...v0.28.1) (2026-12-16)


### Bug Fixes

* leave events with a retired venue or org out of site builds ([7b96130](https://github.com/raph714/roguetoday.events/commit/7b961300ffdfdb688d0bef5273e1f1439ccb0e421f558948250a29644618e609))

## [0.28.0](https://github.com/raph714/roguetoday.events/compare/v0.27.2...v0.28.0) (2026-12-15)


### Features

* set_addresses tool for places, and the Census geocoder for rural street addresses ([7db236a](https://github.com/raph714/roguetoday.events/commit/7db236a55a6bb53625369075f7dfbe2436808b331944a4032d4b4565ede634a1))

## [0.27.2](https://github.com/raph714/roguetoday.events/compare/v0.27.1...v0.27.2) (2026-12-15)


### Bug Fixes

* geocoder stops on errors instead of filing venues as not found, and reports each build ([b8f5d71](https://github.com/raph714/roguetoday.events/commit/b8f5d7148a198c11d6b2772f20f0515c86f0cbb91b3979a37fe00219e297db7b))

## [0.27.1](https://github.com/raph714/roguetoday.events/compare/v0.27.0...v0.27.1) (2026-12-15)


### Bug Fixes

* geocoder tries harder before leaving a venue off the map ([ec54d5c](https://github.com/raph714/roguetoday.events/commit/ec54d5c2762b732efbb4325c237531f85a838b8621da5de06da07660e7380a34))

## [0.27.0](https://github.com/raph714/roguetoday.events/compare/v0.26.1...v0.27.0) (2026-12-15)


### Features

* public map runs the full width of the window and stands taller ([b7b1fb4](https://github.com/raph714/roguetoday.events/commit/b7b1fb4810acdef23be52ac6b8168a60f24cd10978b0ff828f72bc404690edea))

## [0.26.1](https://github.com/raph714/roguetoday.events/compare/v0.26.0...v0.26.1) (2026-12-14)


### Bug Fixes

* network graph runs edge to edge with no frame ([aa5450e](https://github.com/raph714/roguetoday.events/commit/aa5450ec427d3b791e879208047a34c4f883119dbba25dcb7ca4c6f37129809d))
* network tab is all graph, with its controls floating over it ([3ecb888](https://github.com/raph714/roguetoday.events/commit/3ecb88858d52355f795886165423aeff1b23be1e025fc8420cc1a26002c2099d))

## [0.26.0](https://github.com/raph714/roguetoday.events/compare/v0.25.2...v0.26.0) (2026-12-14)


### Features

* **admin:** one Orgs tab for every org, venues included ([dd30c65](https://github.com/raph714/roguetoday.events/commit/dd30c6595bae3955d567604fa56f52c861d8b70412aa33433bc392f3d76c6ed0))

## [0.25.2](https://github.com/raph714/roguetoday.events/compare/v0.25.1...v0.25.2) (2026-12-14)


### Bug Fixes

* network graph fills the whole window ([d34ab53](https://github.com/raph714/roguetoday.events/commit/d34ab53f1b5d379a1a6a2baa02b29fdcfda82cb8defa518b287712581dbf9036))

## [0.25.1](https://github.com/raph714/roguetoday.events/compare/v0.25.0...v0.25.1) (2026-12-14)


### Bug Fixes

* migration doesn't fold a venue into an organizer by a shared link alone ([04c859b](https://github.com/raph714/roguetoday.events/commit/04c859bd54e2ff1e8ca5603d21b23ed8ee2061caa8e59ca91860486891e03162))

## [0.25.0](https://github.com/raph714/roguetoday.events/compare/v0.24.0...v0.25.0) (2026-12-14)


### ⚠ BREAKING CHANGES

* run migrate_to_orgs with apply right after this deploys; until then events still point at the old venues.

### Features

* everyone is an org: venues are orgs of kind venue, events record their organizer ([67005d2](https://github.com/raph714/roguetoday.events/commit/67005d22404a3342ac49cc607d3144d0f48129a69f5eb23c0aa4d804a970dc34))

## [0.24.0](https://github.com/raph714/roguetoday.events/compare/v0.23.1...v0.24.0) (2026-12-14)


### Features

* one record per business: venues host others, orgs can be their own place ([32336f3](https://github.com/raph714/roguetoday.events/commit/32336f353b0dda5f7707680e4b3e2fda40d23bd7998d27d169d08bec085dbc71))


### Bug Fixes

* draw venue-run orgs as orgs in the network graph, not as venues ([256ec25](https://github.com/raph714/roguetoday.events/commit/256ec253c81fc6c40551ee466074a323a54855d803e0a872b6c61a10153e75c1))

## [0.23.1](https://github.com/raph714/roguetoday.events/compare/v0.23.0...v0.23.1) (2026-12-14)


### Bug Fixes

* map tiles from OpenStreetMap, since CARTO now needs an API key ([6044511](https://github.com/raph714/roguetoday.events/commit/60445118cb77ebb9f416d9a65af4eb2a01112801a58102d8ca027bc4d0398d9f))

## [0.23.0](https://github.com/raph714/roguetoday.events/compare/v0.22.0...v0.23.0) (2026-12-14)


### Features

* Approve all button on the admin review tab ([5abfeb7](https://github.com/raph714/roguetoday.events/commit/5abfeb737c2ccd1aa723cc0ada3423c0985b131c2e45419ac37864a1327b3f2d))

## [0.22.0](https://github.com/raph714/roguetoday.events/compare/v0.21.1...v0.22.0) (2026-12-14)


### Features

* map view on the public site ([d9d2e4a](https://github.com/raph714/roguetoday.events/commit/d9d2e4a39f560f0a1771f527dd34a93a9b5393c5e4f1ac5abf0a5b19cc8e57e9))
* scan_leads MCP tool reads many leads' sites on the server ([5d30ef5](https://github.com/raph714/roguetoday.events/commit/5d30ef5958fd3ba9cc72409bd42e2a3993ab820456a0dc35dc073b81b81e9f23))


### Bug Fixes

* keep scan tests free of Cloud Functions packages ([850ed67](https://github.com/raph714/roguetoday.events/commit/850ed674eb27beef322ec91cbf57a757923d331f42f011d878a2fb41c6e42736))

## [0.21.1](https://github.com/raph714/roguetoday.events/compare/v0.21.0...v0.21.1) (2026-12-14)


### Bug Fixes

* catch duplicate events with different start times or misspelled titles ([a5e9a3f](https://github.com/raph714/roguetoday.events/commit/a5e9a3fe4403ae9cbef40c16f7a59b1bda5825224255106d015ff702aca27ab6))

## [0.21.0](https://github.com/raph714/roguetoday.events/compare/v0.20.0...v0.21.0) (2026-12-14)


### Features

* food trucks get their own org kind ([af109f0](https://github.com/raph714/roguetoday.events/commit/af109f03489dce7ba31df4989271d9ec4167d07ee9b78da7163986bee602200e))
* **mcp:** list_orgs can filter to food trucks ([da96346](https://github.com/raph714/roguetoday.events/commit/da963462f0c737d7c3d8260eada2dc837f564e38e8589ea1cdf1564f26482184))

## [0.20.0](https://github.com/raph714/roguetoday.events/compare/v0.19.0...v0.20.0) (2026-12-13)


### Features

* **mcp:** show names in merge_places approval prompts ([4cc19cc](https://github.com/raph714/roguetoday.events/commit/4cc19ccfaf5b6493ac5500ee88bbd6ed871d146adcbe8cc3874030549fb40bf8))

## [0.19.0](https://github.com/raph714/roguetoday.events/compare/v0.18.0...v0.19.0) (2026-12-12)


### Features

* list_orgs connector tool to find orgs missing a link ([37da8c5](https://github.com/raph714/roguetoday.events/commit/37da8c5048b9b27a8bd1326e5be99cd475c37e2a94847bd15b32589fdd43a3d9))

## [0.18.0](https://github.com/raph714/roguetoday.events/compare/v0.17.1...v0.18.0) (2026-12-12)


### Features

* reject_event and merge_places connector tools ([00f13b3](https://github.com/raph714/roguetoday.events/commit/00f13b362da4fb9c0e167f31b2720df414bb373164eda94f83b0640fa10c6bc8))

## [0.17.1](https://github.com/raph714/roguetoday.events/compare/v0.17.0...v0.17.1) (2026-12-12)


### Bug Fixes

* read the Instagram token from the META_IG_TOKEN secret ([93a3b5d](https://github.com/raph714/roguetoday.events/commit/93a3b5da4ded3c44db8b71ec60454ec18fe5e0b86cd37510874f8dcb902ff20b))

## [0.17.0](https://github.com/raph714/roguetoday.events/compare/v0.16.0...v0.17.0) (2026-12-11)


### Features

* read_instagram connector tool via Meta Business Discovery ([614cdd4](https://github.com/raph714/roguetoday.events/commit/614cdd4263c91ec7a1dd0b54cebacaf9b9e3e8c824d890918fb467095f2771ad))

## [0.16.0](https://github.com/raph714/roguetoday.events/compare/v0.15.0...v0.16.0) (2026-12-11)


### Features

* find and merge duplicate orgs, and match orgs by loose name ([a67ffe3](https://github.com/raph714/roguetoday.events/commit/a67ffe3816428cd2a349941ddd3e0cd483442bd534b9e953c8243f371ca6678e))


### Bug Fixes

* match venues by street address and loose name, and let admins merge duplicate venues ([bd6aec6](https://github.com/raph714/roguetoday.events/commit/bd6aec6435ef4eedba5290d80da353fc55cd1c122ff3fbc98af03818eb37c88f))

## [0.15.0](https://github.com/raph714/roguetoday.events/compare/v0.14.2...v0.15.0) (2026-12-11)


### Features

* open a share dialog where the browser has no share sheet ([2baca86](https://github.com/raph714/roguetoday.events/commit/2baca86374e4ef0991d709401690146113eafa45f7619ff1a907e99acbf65858))
* share buttons for the site and for each event ([27e4b9d](https://github.com/raph714/roguetoday.events/commit/27e4b9d25463a0e92aae2843646ab61d482c68b6269335a5058872364c30e8b9))

## [0.14.2](https://github.com/raph714/roguetoday.events/compare/v0.14.1...v0.14.2) (2026-12-11)


### Bug Fixes

* hide the result count when filtering by town ([7cfdc91](https://github.com/raph714/roguetoday.events/commit/7cfdc91802dafea770363db54b890f208e37e3e1aeeca4fddfa1063cef920524))

## [0.14.1](https://github.com/raph714/roguetoday.events/compare/v0.14.0...v0.14.1) (2026-12-11)


### Bug Fixes

* hide the result count when searching ([f48ad9b](https://github.com/raph714/roguetoday.events/commit/f48ad9b5f3db35f93d4b6442ce078cc2bf03cd852859a51b85463e1d8826e2a4))

## [0.14.0](https://github.com/raph714/roguetoday.events/compare/v0.13.0...v0.14.0) (2026-12-11)


### Features

* filter events by town ([ccccfb1](https://github.com/raph714/roguetoday.events/commit/ccccfb1a5cfc13e01ad1e108a256e185118c43e0527b1e36e1682ee77c81f212))

## [0.13.0](https://github.com/raph714/roguetoday.events/compare/v0.12.2...v0.13.0) (2026-12-11)


### Features

* discovery finds food trucks and the venues that host them ([4a87800](https://github.com/raph714/roguetoday.events/commit/4a87800d92bdc5639d9ad66588c75f75b0ed0ffb6ebc3f63e876bf9a41d78ac7))

## [0.12.2](https://github.com/raph714/roguetoday.events/compare/v0.12.1...v0.12.2) (2026-12-11)


### Bug Fixes

* hover card printed null for events without a price ([473d1af](https://github.com/raph714/roguetoday.events/commit/473d1af02fe6371f11b8c8cddd49db6c9376c0ca00ab55aaa9fed2a8b54c0ec9))

## [0.12.1](https://github.com/raph714/roguetoday.events/compare/v0.12.0...v0.12.1) (2026-12-11)


### Bug Fixes

* hide placeholder values like "null" on events ([7dbea94](https://github.com/raph714/roguetoday.events/commit/7dbea94c71d2e0f5cc313283da2a3c6c2edf15d1cb05eb6fb612c553f93eb860))

## [0.12.0](https://github.com/raph714/roguetoday.events/compare/v0.11.0...v0.12.0) (2026-12-11)


### Features

* calendar rows show details on hover ([c0623e0](https://github.com/raph714/roguetoday.events/commit/c0623e08c7c5ed8e5b5275c7c181cdaa2d9e70d2e02a531daf82842d78da389e))
* discovery adds acts to flagged events ([76aec54](https://github.com/raph714/roguetoday.events/commit/76aec5433c0c7a58e857e7aa905327726fafc0677ae52cfac8594e513dd15ac4))

## [0.11.0](https://github.com/raph714/roguetoday.events/compare/v0.10.0...v0.11.0) (2026-12-11)


### Features

* sticky top bar with live search on the main site ([591063f](https://github.com/raph714/roguetoday.events/commit/591063fc740931566e9741c9f47683d00c867047e8896bdd1421c099ac8f9b27))

## [0.10.0](https://github.com/raph714/roguetoday.events/compare/v0.9.1...v0.10.0) (2026-12-11)


### Features

* admin tabs in the top bar ([903a2ad](https://github.com/raph714/roguetoday.events/commit/903a2ad42bbb89dceb379405d4592bc9965e8181d80ee34277f117069ac5b75c))
* events say they have vendors instead of listing them ([9e76847](https://github.com/raph714/roguetoday.events/commit/9e7684762acb83f15f38847fb0594466842109b490792936334662843d0c156e))
* hidden vendor list on events for the network ([6b17aa7](https://github.com/raph714/roguetoday.events/commit/6b17aa7cafc0fb8c55012c538c9f0f6d5a3666f4a9ce29e0cbca7335942411be))

## [0.9.1](https://github.com/raph714/roguetoday.events/compare/v0.9.0...v0.9.1) (2026-12-10)


### Bug Fixes

* load the review queue's links in a few batched reads ([f24c0a4](https://github.com/raph714/roguetoday.events/commit/f24c0a413d04aa13cd840e583ee81befca6f13cdacca77ac47e911315ce4b66b))

## [0.9.0](https://github.com/raph714/roguetoday.events/compare/v0.8.1...v0.9.0) (2026-12-10)


### Features

* flag events to have discovery find their lineup ([75135bd](https://github.com/raph714/roguetoday.events/commit/75135bdb369837d932e0584c6d9f522c1a7c86e577681c7c0a7a08c974e432f8))


### Bug Fixes

* match social profile links however the handle is written ([8891bd3](https://github.com/raph714/roguetoday.events/commit/8891bd3a19cb76dc59378e861276069c7ec798be09d636dc4373a251c24818d4))

## [0.8.1](https://github.com/raph714/roguetoday.events/compare/v0.8.0...v0.8.1) (2026-12-10)


### Bug Fixes

* link AI events to the page they were found on ([1fd5a3d](https://github.com/raph714/roguetoday.events/commit/1fd5a3d62e345d6a289391bd42e0e8db9ee3526c1f013d1dd311ff297768f36a))

## [0.8.0](https://github.com/raph714/roguetoday.events/compare/v0.7.0...v0.8.0) (2026-12-10)


### Features

* yield-ranked leads, add_orgs for market rosters, vendor-first discovery ([02a47e9](https://github.com/raph714/roguetoday.events/commit/02a47e973840e4d1cfe27452df7f141e5187a0b8982d0fb6aaa991fc22f49b53))

## [0.7.0](https://github.com/raph714/roguetoday.events/compare/v0.6.1...v0.7.0) (2026-12-10)


### Features

* venues, orgs and network graph tabs in admin ([618d4b2](https://github.com/raph714/roguetoday.events/commit/618d4b27fe3ef06091c3a1f987babbb500215246e07363c691580e2ee7c22760))
* venues, orgs and network graph tabs in admin ([28eede8](https://github.com/raph714/roguetoday.events/commit/28eede8fa32beb742f2ae833709a2b48b77312837240009b1cc9d7d0eca442d6))

## [0.6.1](https://github.com/raph714/roguetoday.events/compare/v0.6.0...v0.6.1) (2026-12-10)


### Bug Fixes

* accept "true"/"false" for connector flags ([1345cc9](https://github.com/raph714/roguetoday.events/commit/1345cc9fe3f7cdd0ee4f8ccb663768ebb2b05994d3276c72f73284e58d4513e6))
* accept "true"/"false" for connector flags ([6d136a8](https://github.com/raph714/roguetoday.events/commit/6d136a843c4559e4e7bba34d719a39b3b0ae54bfd150e3b70d3795a89d8aeece))

## [0.6.0](https://github.com/raph714/roguetoday.events/compare/v0.5.0...v0.6.0) (2026-12-10)


### Features

* focus discovery on small businesses and makers ([4437dbb](https://github.com/raph714/roguetoday.events/commit/4437dbb47ce466e0543d1e55addd6a2e972d35a28d4fcfa57a31e45c8d65ab5d))
* focus discovery on small businesses and makers ([0aa13cf](https://github.com/raph714/roguetoday.events/commit/0aa13cf11190a8f693697c8672dc8811830872822a1adb734b670863837912e5))

## [0.5.0](https://github.com/raph714/roguetoday.events/compare/v0.4.1...v0.5.0) (2026-12-10)


### Features

* network discovery from known orgs and venues ([8dfd25d](https://github.com/raph714/roguetoday.events/commit/8dfd25dfd086cb13942e1182225e184a082fe16957f1f7d1133ff3b98c1c29d7))

## [0.4.1](https://github.com/raph714/roguetoday.events/compare/v0.4.0...v0.4.1) (2026-12-10)


### Bug Fixes

* skip Firebase Extensions in deploys ([0177bfe](https://github.com/raph714/roguetoday.events/commit/0177bfe270f8dee3827a55f4318a60f0fbd0e142b5e53f9f657b8c9bd917ecbd))

## [0.4.0](https://github.com/raph714/roguetoday.events/compare/v0.3.0...v0.4.0) (2026-12-10)


### Features

* event data pipeline, admin review and static publishing ([917268d](https://github.com/raph714/roguetoday.events/commit/917268d33aa34e37d54911657361b2b5d734af0a478399f1c21335cc8d03ec8b))


### Bug Fixes

* run the functions install before deploy ([54471b4](https://github.com/raph714/roguetoday.events/commit/54471b45086b35cf405d0f8208de02abc0e82ba0db75c96ebd0944c809df1bb4))

## [0.3.0](https://github.com/raph714/roguetoday.events/compare/v0.2.0...v0.3.0) (2026-12-09)


### Features

* editorial look with the view toggle in the top bar ([#8](https://github.com/raph714/roguetoday.events/issues/8)) ([8c468a2](https://github.com/raph714/roguetoday.events/commit/8c468a271027b2fe0f15f0a01019797703e0276e9ee7198c3bb1fa0bf65f8dcc))

## [0.2.0](https://github.com/raph714/roguetoday.events/compare/v0.1.0...v0.2.0) (2026-12-09)


### Features

* add admin dashboard shell with Google sign-in and admin allowlist ([e81de94](https://github.com/raph714/roguetoday.events/commit/e81de94f4f26813f34eb5826d9d5462d7a813296facfb68f109dd72f7725d783))


### Bug Fixes

* report undeployed Firestore rules instead of showing 'not an admin' ([8817de2](https://github.com/raph714/roguetoday.events/commit/8817de26506db9fa9f184f62def5f24a8fd1ad9aee590a1ea65c34dac22f0f1c))

## 0.1.0 (2026-12-09)


### Features

* add upcoming events front page with list and calendar views ([1c5569f](https://github.com/raph714/roguetoday.events/commit/1c5569f149d714e86cc6d9b4122e080b2be56574c1f8d26c186790ca76c570f2))
