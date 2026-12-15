// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {HashAccount, HashAccountFactory} from "../src/HashAccount.sol";
import {MirrorOracle} from "../src/MirrorOracle.sol";
import {MockUSDG} from "../src/MockUSDG.sol";
import {OutcomeBook} from "../src/OutcomeBook.sol";

/// A signer written the slow, obvious way, to check the verifier in the contract against.
contract Keys {
    function sk(bytes32 seed, uint32 epoch, uint32 leaf, uint256 c) public pure returns (bytes32) {
        return keccak256(abi.encodePacked(seed, epoch, leaf, uint8(c)));
    }

    function chain(bytes32 v, uint256 from, uint256 to, uint32 leaf, uint256 c) public pure returns (bytes32) {
        for (uint256 s = from; s < to; s++) v = keccak256(abi.encodePacked(v, leaf, uint8(c), uint8(s)));
        return v;
    }

    function leafOf(bytes32 seed, uint32 epoch, uint32 leaf) public pure returns (bytes32) {
        bytes32[67] memory ends;
        for (uint256 c; c < 67; c++) ends[c] = chain(sk(seed, epoch, leaf, c), 0, 15, leaf, c);
        return keccak256(abi.encodePacked(ends));
    }

    function digits(bytes32 d) public pure returns (uint256[67] memory n) {
        uint256 sum;
        for (uint256 c; c < 64; c++) {
            n[c] = (uint256(d) >> (252 - 4 * c)) & 15;
            sum += 15 - n[c];
        }
        for (uint256 c; c < 3; c++) n[64 + c] = (sum >> (8 - 4 * c)) & 15;
    }

    function sign(bytes32 seed, uint32 epoch, uint32 leaf, bytes32 d) public pure returns (bytes32[67] memory sig) {
        uint256[67] memory n = digits(d);
        for (uint256 c; c < 67; c++) sig[c] = chain(sk(seed, epoch, leaf, c), 0, n[c], leaf, c);
    }

    /// root and the path of one leaf, for a tree of 2^h leaves
    function tree(bytes32 seed, uint32 epoch, uint32 h, uint32 leaf) public pure returns (bytes32 root, bytes32[] memory path) {
        uint256 n = uint256(1) << h;
        bytes32[] memory level = new bytes32[](n);
        for (uint256 i; i < n; i++) level[i] = leafOf(seed, epoch, uint32(i));
        path = new bytes32[](h);
        uint256 idx = leaf;
        for (uint256 k; k < h; k++) {
            path[k] = level[idx ^ 1];
            uint256 m = level.length / 2;
            bytes32[] memory up = new bytes32[](m);
            for (uint256 i; i < m; i++) up[i] = keccak256(abi.encodePacked(level[2 * i], level[2 * i + 1]));
            level = up;
            idx >>= 1;
        }
        root = level[0];
    }
}

contract HashAccountTest {
    Keys k = new Keys();
    HashAccountFactory f = new HashAccountFactory();
    MockUSDG usdg = new MockUSDG();
    bytes32 constant SEED = keccak256("seed one");
    uint32 constant H = 2; // four keys: three to spend, the last to rotate
    HashAccount a;

    function setUp() public {
        (bytes32 root,) = k.tree(SEED, 0, H, 0);
        address want = f.addressOf(root, H);
        a = HashAccount(f.create(root, H));
        require(address(a) == want, "address is predictable");
        usdg.mint(address(a), 1000e6);
    }

    function _pay(address to, uint256 amt) internal view returns (HashAccount.Call[] memory calls) {
        calls = new HashAccount.Call[](1);
        calls[0] = HashAccount.Call(address(usdg), abi.encodeCall(usdg.transfer, (to, amt)));
    }

    function _send(HashAccount.Call[] memory calls, bytes32 seed, uint32 epoch, uint32 h) internal returns (bool) {
        uint32 i = a.next();
        (, bytes32[] memory path) = k.tree(seed, epoch, h, i);
        return a.execute(calls, i, k.sign(seed, epoch, i, a.digest(i, calls)), path);
    }

    /// a signature that was given out and lost: the owner moves on to a later key and the lost one dies
    function testSkippingAKeyRetiresIt() public {
        HashAccount.Call[] memory lost = _pay(address(0xBAD), 900e6);
        (, bytes32[] memory p0) = k.tree(SEED, 0, H, 0);
        (, bytes32[] memory p1) = k.tree(SEED, 0, H, 1);
        bytes32[67] memory sig0 = k.sign(SEED, 0, 0, a.digest(0, lost));
        HashAccount.Call[] memory calls = _pay(address(0xBEEF), 10e6);
        require(a.execute(calls, 1, k.sign(SEED, 0, 1, a.digest(1, calls)), p1), "key 1 signs while key 0 is unused");
        require(a.next() == 2 && a.keysLeft() == 2, "both retired");
        try a.execute(lost, 0, sig0, p0) { revert("the lost signature ran"); } catch {}
        // the index is part of the message: key 2 cannot carry what key 1 signed
        (, bytes32[] memory p2) = k.tree(SEED, 0, H, 2);
        bytes32[67] memory sig2 = k.sign(SEED, 0, 2, a.digest(1, calls));
        try a.execute(calls, 2, sig2, p2) { revert("a message moved to another key"); } catch {}
        // no key beyond the set, and the last one is still reserved when reached by skipping
        try a.execute(calls, 4, sig2, p2) { revert("a key outside the set"); } catch {}
        (, bytes32[] memory p3) = k.tree(SEED, 0, H, 3);
        bytes32[67] memory sig3 = k.sign(SEED, 0, 3, a.digest(3, calls));
        try a.execute(calls, 3, sig3, p3) { revert("the last key paid"); } catch {}
        require(usdg.balanceOf(address(0xBAD)) == 0 && a.next() == 2, "nothing else moved");
    }

    function testOpeningTwiceReturnsTheSameAccount() public {
        (bytes32 root,) = k.tree(SEED, 0, H, 0);
        require(_send(_pay(address(0xBEEF), 1e6), SEED, 0, H), "used once");
        require(f.create(root, H) == address(a) && a.next() == 1, "same account, state untouched");
        // the height is part of the address: another height is another account
        require(f.create(root, H + 1) != address(a), "another height");
    }

    function testSignedBatchRuns() public {
        require(_send(_pay(address(0xBEEF), 100e6), SEED, 0, H), "ran");
        require(usdg.balanceOf(address(0xBEEF)) == 100e6 && a.next() == 1 && a.keysLeft() == 3, "paid once, one key spent");
    }

    function testWrongKeyIsRefused() public {
        HashAccount.Call[] memory calls = _pay(address(0xBEEF), 100e6);
        (, bytes32[] memory path) = k.tree(SEED, 0, H, 0);
        bytes32[67] memory sig = k.sign(keccak256("someone else"), 0, 0, a.digest(0, calls));
        try a.execute(calls, 0, sig, path) { revert("accepted a foreign key"); } catch {}
        require(a.next() == 0 && usdg.balanceOf(address(a)) == 1000e6, "nothing moved");
    }

    function testSignatureDoesNotCoverAnotherBatch() public {
        HashAccount.Call[] memory calls = _pay(address(0xBEEF), 100e6);
        (, bytes32[] memory path) = k.tree(SEED, 0, H, 0);
        bytes32[67] memory sig = k.sign(SEED, 0, 0, a.digest(0, calls));
        try a.execute(_pay(address(0xBAD), 1000e6), 0, sig, path) { revert("signature moved to another batch"); } catch {}
        require(a.execute(calls, 0, sig, path), "the signed batch still runs");
    }

    function testSignatureCannotBeReplayed() public {
        HashAccount.Call[] memory calls = _pay(address(0xBEEF), 100e6);
        (, bytes32[] memory path) = k.tree(SEED, 0, H, 0);
        bytes32[67] memory sig = k.sign(SEED, 0, 0, a.digest(0, calls));
        a.execute(calls, 0, sig, path);
        try a.execute(calls, 0, sig, path) { revert("replayed"); } catch {}
        require(usdg.balanceOf(address(0xBEEF)) == 100e6, "paid once");
    }

    function testBrokenBatchStillSpendsTheKey() public {
        require(!_send(_pay(address(0xBEEF), 5000e6), SEED, 0, H), "the transfer fails");
        require(a.next() == 1 && usdg.balanceOf(address(a)) == 1000e6, "key spent, funds untouched");
        require(_send(_pay(address(0xBEEF), 10e6), SEED, 0, H), "the next key works");
    }

    /// whatever gas limit a courier picks, a batch either runs or leaves no trace: the key is never spent for nothing
    function testFuzzNoGasLimitWastesAKey(uint256 gasLimit) public {
        gasLimit = 100_000 + gasLimit % 900_000;
        HashAccount.Call[] memory calls = _pay(address(0xBEEF), 100e6);
        (, bytes32[] memory path) = k.tree(SEED, 0, H, 0);
        bytes memory data = abi.encodeCall(a.execute, (calls, 0, k.sign(SEED, 0, 0, a.digest(0, calls)), path));
        (bool sent,) = address(a).call{gas: gasLimit}(data);
        require(a.next() == (sent ? 1 : 0) && usdg.balanceOf(address(0xBEEF)) == (sent ? 100e6 : 0), "half a batch");
        if (!sent) a.execute(calls, 0, k.sign(SEED, 0, 0, a.digest(0, calls)), path);
        require(a.next() == 1 && usdg.balanceOf(address(0xBEEF)) == 100e6, "the same signature works with enough gas");
    }

    /// the same for what people sign most: an approval and an order that trades, three contracts deep
    function testFuzzNoGasLimitWastesAnOrder(uint256 gasLimit) public {
        gasLimit = 200_000 + gasLimit % 1_300_000;
        MirrorOracle oracle = new MirrorOracle(address(usdg), 10e6, 7200, 3 days, address(this), address(0xFEE));
        OutcomeBook book = new OutcomeBook(address(usdg), address(oracle), address(0xFEE), 100);
        usdg.mint(address(this), 100e6);
        usdg.approve(address(book), 100e6);
        for (uint16 p = 600; p < 604; p++) book.place(7, false, false, p, 5e6, 0, 40);
        HashAccount.Call[] memory calls = new HashAccount.Call[](2);
        calls[0] = HashAccount.Call(address(usdg), abi.encodeCall(usdg.approve, (address(book), 100e6)));
        calls[1] = HashAccount.Call(address(book), abi.encodeCall(book.place, (7, true, false, 650, 20e6, 0, 40)));
        (, bytes32[] memory path) = k.tree(SEED, 0, H, 0);
        (bool sent,) = address(a).call{gas: gasLimit}(abi.encodeCall(a.execute, (calls, 0, k.sign(SEED, 0, 0, a.digest(0, calls)), path)));
        require(a.next() == (sent ? 1 : 0) && book.sharesOf(7, 0, address(a)) == (sent ? 20e6 : 0), "half an order");
        require(usdg.balanceOf(address(book)) == book.totalCash() + book.totalBacking() + book.totalLocked(), "solvent");
    }

    function testRunAndRotateAreClosedToOutsiders() public {
        try a.run(_pay(address(this), 1000e6)) { revert("run was open"); } catch {}
        try a.rotate(keccak256("mine"), 2) { revert("rotate was open"); } catch {}
    }

    function testLastKeyOnlyRotatesAndNewSetWorks() public {
        for (uint256 i; i < 3; i++) _send(_pay(address(0xBEEF), 1e6), SEED, 0, H);
        require(a.keysLeft() == 1, "one key left");
        HashAccount.Call[] memory pay = _pay(address(0xBEEF), 1e6);
        (, bytes32[] memory path) = k.tree(SEED, 0, H, 3);
        bytes32[67] memory sig = k.sign(SEED, 0, 3, a.digest(3, pay));
        try a.execute(pay, 3, sig, path) { revert("last key paid"); } catch {}

        bytes32 seed2 = keccak256("seed two");
        (bytes32 root2,) = k.tree(seed2, 1, 3, 0);
        HashAccount.Call[] memory rot = new HashAccount.Call[](1);
        rot[0] = HashAccount.Call(address(a), abi.encodeCall(a.rotate, (root2, 3)));
        require(_send(rot, SEED, 0, H), "rotated");
        require(a.root() == root2 && a.epoch() == 1 && a.next() == 0 && a.keysLeft() == 8, "new set installed");
        require(_send(_pay(address(0xBEEF), 7e6), seed2, 1, 3), "the new set signs");
        // an old-set signature is worthless now
        HashAccount.Call[] memory again = _pay(address(0xBAD), 1e6);
        (, bytes32[] memory oldPath) = k.tree(SEED, 0, H, 1);
        try a.execute(again, 1, k.sign(SEED, 0, 1, a.digest(1, again)), oldPath) { revert("old set signed"); } catch {}
    }

    /// any message, any of the spendable keys: the contract's verifier agrees with the reference signer
    function testFuzzVerifierMatchesSigner(bytes32 seed, uint96 amt) public {
        (bytes32 root,) = k.tree(seed, 0, 1, 0);
        HashAccount b = new HashAccount(root, 1);
        usdg.mint(address(b), amt);
        HashAccount.Call[] memory calls = _pay(address(0xCAFE), amt);
        (, bytes32[] memory path) = k.tree(seed, 0, 1, 0);
        require(b.execute(calls, 0, k.sign(seed, 0, 0, b.digest(0, calls)), path), "verifies");
        // flip one chain value: the signature must die
        bytes32[67] memory sig = k.sign(seed, 0, 0, a.digest(0, calls));
        sig[uint256(seed) % 67] ^= bytes32(uint256(1));
        try a.execute(calls, 0, sig, path) { revert("accepted a damaged signature"); } catch {}
    }
}
