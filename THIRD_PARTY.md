# Third-party dependencies and licensing

TriGame Ascendant contains no third-party code and no copied assets.
All geometry, materials and the Sanctum environment are original and
procedurally generated.

Runtime dependencies:

- Python 3.10+ standard library — required, PSF License.
- NumPy — optional; used automatically when installed for the vectorized
  CPU rasterizer, with a pure-Python fallback of identical output.
  BSD-3-Clause license (numpy.org). Not vendored.
- WebGL runtime (`web/index.html`) — no libraries; browser WebGL1 API only.

The engine itself is proprietary: © Axiom Zeta Innovations LLC,
all rights reserved (see LICENSE).
